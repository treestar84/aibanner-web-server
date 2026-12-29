import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { postgresFixture } from "../db/pg-test-fixture";
import { toOriginSources, type EventContext } from "./event_context";
import type { NormalizedKeyword } from "./keywords";
import type { RssItem } from "./rss";
import { SourceDisabledError } from "./source_report";
import type { CollectSourcesOptions } from "./tavily";

// 실제 오케스트레이터를 실행한다. 외부 수집·검색·모델 호출만 고정하고
// 점수, 순위, 회차 생성, Neon 직렬화와 모든 저장 쿼리는 실제 구현을 쓴다.
const requireLocal = createRequire(import.meta.url);
const names = [
  "Alpina", "Beryl", "Caspian", "Delphinium", "Elephant", "Fjord", "Glacier",
  "Horizon", "Indigo", "Jasmine", "Kestrel", "Lunar", "Marigold", "Nordic",
  "Orchid", "Panda", "Quartz", "Redwood", "Silver", "Topaz", "Umbra", "Violet",
];

function pipelineFixture() {
  const rows: RssItem[] = names.map((name, i) => ({
    title: name, summary: name + " launches an AI assistant", feedTitle: "Example", lang: "en",
    sourceDomain: "example.org", link: "https://example.org/" + name, tier: "P0_CURATED",
    publishedAt: new Date(Date.now() - (i + 1) * 60_000),
  }));
  const fixture = {
    failSummary: true, missingSources: false, remaining: 0, exaEnabled: false,
    searchRequests: [] as CollectSourcesOptions[],
  };
  const mocks: Record<string, unknown> = {
    "./rss": { collectRssItems: async () => rows },
    "./reddit_source": { collectRedditItems: async () => { throw new SourceDisabledError(); } },
    "./hn_source": { collectHnItems: async () => { throw new Error("fixture offline"); } },
    "./youtube_source": { collectYoutubeItems: async () => ({
      items: [], partCount: 19,
      problems: ["one", "two", "three"].map((part) => ({ part, reason: "HTTP 503" })),
    }) },
    "./keywords": {
      normalizeKeywords: async (items: RssItem[]): Promise<NormalizedKeyword[]> =>
        items.map((item, i) => ({
          keyword: item.title, keywordId: item.title.toLowerCase(), aliases: [],
          candidates: {
            text: item.title, count: 1, tier: item.tier, domains: new Set([item.sourceDomain]),
            latestAt: item.publishedAt, matchedItems: new Set([i]), domainBonus: 0, authorityOverride: 0,
          },
        })),
    },
    "./naver_datalab": { resolveDatalabConfig: () => ({ enabled: false, candidateLimit: 0 }) },
    "./search_budget": { ...requireLocal("./search_budget"), checkTavilyCredits: async () => ({ remaining: fixture.remaining, available: [] }) },
    "./exa_source": { isExaEnabled: () => fixture.exaEnabled },
    "./tavily": {
      collectSources: async (_name: string, context: EventContext, options: CollectSourcesOptions) => {
        fixture.searchRequests.push(options);
        const original = toOriginSources(context);
        const extra = { ...original[0], url: original[0].url + "/extra", provider: "tavily", publishedAt: null };
        return { news: fixture.missingSources ? [] : [...original, extra], social: [], data: [] };
      },
    },
    "./summarize": {
      batchTranslateTitles: async (titles: string[]) => titles,
      classifyKeywordType: async (keywords: string[]) => keywords.map(() => "keep"),
    },
    "./jina_reader": { fetchTopSourceFullTexts: async () => [] },
    "./og-parser": {
      batchExtractArticleMetadata: async (urls: string[]) => new Map(urls.map((url) =>
        [url, { imageUrl: null, publishedAt: "2021-12-21T01:20:09Z" }])),
    },
    "./topic_summary": {
      writeTopicSummary: async ({ keyword }: { keyword: string }) => {
        if (fixture.failSummary) throw new Error("fixture summary failure");
        return {
          ko: { summary: "한글 요약 " + keyword, bullets: [] },
          en: { summary: "Summary " + keyword, bullets: [] },
        };
      },
    },
  };
  const output = ts.transpileModule(readFileSync(new URL("./snapshot.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {} as typeof import("./snapshot");
  runInNewContext(output, {
    exports, Date, URL, process: { env: {} },
    require(id: string) {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id.endsWith("_source")) return new Proxy({}, { get: () => async () => [] });
      return requireLocal(id);
    },
  });
  return { fixture, run: exports.runSnapshotPipeline };
}

test("회차 준비 실패 후 재시도하면 상세 10개·후보 20개와 성공한 소스 시각만 공개한다", async (t) => {
  const { db } = await postgresFixture(t);
  const { run, fixture } = pipelineFixture();
  const count = async (table: string) =>
    (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM " + table)).rows[0].n;

  await assert.rejects(run(), /Snapshot preparation failed/);
  assert.equal(await count("snapshots"), 0);
  assert.equal(await count("source_ingestion_state"), 0);
  fixture.failSummary = false;
  fixture.missingSources = true;
  await assert.rejects(run(), /No complete detailed keywords/);
  assert.equal(await count("snapshots"), 0);
  assert.equal(await count("source_ingestion_state"), 0);

  fixture.missingSources = false;
  // 배포 DB에는 후속 기능용 publication_status가 없어도 원자적으로 발행돼야 한다.
  await db.exec("ALTER TABLE snapshots DROP COLUMN publication_status");
  await db.exec("ALTER TABLE snapshot_candidates ADD CONSTRAINT interrupted CHECK (keyword_normalized <> 'alpina')");
  await assert.rejects(run(), /interrupted/i);
  for (const table of ["snapshots", "keywords", "sources", "keyword_aliases", "snapshot_candidates",
      "source_ingestion_state", "keyword_daily_stats"]) assert.equal(await count(table), 0);
  await db.exec("ALTER TABLE snapshot_candidates DROP CONSTRAINT interrupted");
  const result = await run();
  assert.equal(result.totalCount, 20);
  assert.equal(result.keywordCount, 10);
  assert.equal(result.incompleteDetails, 0);
  assert.equal(result.candidateCount, 20);
  assert.equal(result.sourceHealth.find((s) => s.key === "hn")?.status, "failed");
  assert.equal(result.sourceHealth.find((s) => s.key === "reddit")?.status, "disabled");
  const youtube = result.sourceHealth.find((s) => s.key === "youtube");
  assert.deepEqual({ ...youtube }, {
    key: "youtube", status: "partial", count: 0, partCount: 19, problemCount: 3,
  });
  assert.equal(await count("source_ingestion_state WHERE source_key IN ('realtime:hn', 'realtime:reddit')"), 0);
  assert.equal(await count("source_ingestion_state WHERE source_key='realtime:rss' AND last_item_count=22"), 1);
  assert.equal(await count("snapshots"), 1);
  assert.equal(await count("keywords WHERE summary_short_en <> '' AND rank <= 10"), 10);
  assert.equal(await count("sources"), 20);
  assert.equal(await count("sources WHERE provider='tavily' AND published_at_utc='2021-12-21T01:20:09Z'"), 10);
  assert.equal(await count("sources WHERE provider='origin' AND published_at_utc>'2021-12-21T01:20:09Z'"), 10);
  assert.equal(await count("keyword_daily_stats"), 20);
  assert.equal(await count("snapshot_candidates"), 20);
  assert.equal(await count("snapshot_candidates c JOIN keywords k ON k.snapshot_id=c.snapshot_id AND k.keyword_id=c.keyword_normalized"), 20);
});

test("Tavily에 검색 20회를 배정해도 중간에 실패할 때의 Exa 한도는 10회다", async (t) => {
  await postgresFixture(t);
  const { run, fixture } = pipelineFixture();
  fixture.failSummary = false;
  fixture.remaining = 10_000;
  fixture.exaEnabled = true;
  await run();
  assert.equal(fixture.searchRequests.length, 10);
  for (const request of fixture.searchRequests) {
    assert.equal(Boolean(request.pool), true);
    assert.deepEqual(request.plan, { broad: true, community: true });
    assert.deepEqual(request.exaPlan, { broad: true, community: false });
  }
});

test("처음부터 Tavily 한도가 없을 때도 Exa를 각 주제에 한 번씩 배정한다", async (t) => {
  await postgresFixture(t);
  const { run, fixture } = pipelineFixture();
  fixture.failSummary = false;
  fixture.exaEnabled = true;
  await run();
  assert.equal(fixture.searchRequests.length, 10);
  for (const request of fixture.searchRequests) {
    assert.equal(Boolean(request.pool), false);
    assert.deepEqual(request.plan, { broad: true, community: false });
    assert.deepEqual(request.exaPlan, request.plan);
  }
});
