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
    searchRequests: [] as CollectSourcesOptions[], summaries: 0,
  };
  const mocks: Record<string, unknown> = {
    "./rss": { collectRssItems: async () => rows },
    "./reddit_source": { collectRedditItems: async () => { throw new SourceDisabledError(); } },
    "./hn_source": { collectHnItems: async () => { throw new Error("fixture offline"); } },
    "./youtube_source": { collectYoutubeItems: async (_window: number, channelHours: (id: string) => number) => {
      channelHours("one");
      return {
        items: [], partCount: 19, activity: { first503: 3, attempts: 19 },
        problems: ["one", "two", "three"].map((part) => ({ part, reason: "HTTP 503" })),
      };
    } },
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
        fixture.summaries++;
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
    key: "youtube", status: "partial", count: 0, partCount: 19, problemCount: 3, failures: { http_503: 3 },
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

test("발행·후보·실행 완료 기록이 함께 커밋되고 합쳐진 예약도 같은 회차를 가리킨다", async t => {
  const { db } = await postgresFixture(t);
  const { claimRun } = await import("../db/pipeline-guards");
  const { recordTrigger, triggerStatus } = await import("../db/snapshot-triggers");
  const { run, fixture } = pipelineFixture();
  fixture.failSummary = false;
  const slot = new Date("2026-12-29T02:10:00Z");
  const early = { mode: "realtime" as const, scheduled: new Date("2026-12-29T00:10:00Z"), triggerId: "101", slot };
  const next = { ...early, scheduled: slot, triggerId: "102" };
  assert.equal(await recordTrigger(early, slot), true);
  assert.equal(await recordTrigger(next, slot), true);
  assert.equal(await recordTrigger({ ...early, slot: new Date(slot.getTime()+7200000) }, new Date()), false);
  assert.equal(await claimRun(early), "claimed");
  assert.equal(await claimRun(next), "running");
  await assert.rejects(run({ run: next }));
  assert.equal((await db.query("SELECT * FROM snapshots")).rows.length, 0);
  assert.equal((await db.query("SELECT * FROM keyword_daily_stats")).rows.length, 0);
  assert.equal((await triggerStatus("101"))?.state, "running");
  const pub = await run({ run: early });
  for (const { triggerId, scheduled } of [early, next]) {
    const result = await triggerStatus(triggerId);
    assert.ok(result?.ok && result.scheduledUtc);
    assert.equal(result?.snapshotId, pub.snapshotId);
    assert.equal(result?.merged, triggerId === "102");
    assert.equal(new Date(result?.scheduledUtc).toISOString(), scheduled.toISOString());
    assert.equal(new Date(result?.slotUtc).toISOString(), slot.toISOString());
    assert.equal(result?.matchedCount, 20);
  }
  await db.exec("DELETE FROM snapshot_candidates WHERE keyword_normalized='alpina'");
  assert.equal((await triggerStatus("102"))?.ok, false);
});

test("비교 설정을 바꿔도 저장된 카드, 쿼리 수, 검색 예산과 생성 횟수가 같다", async t => {
  const old = process.env.PUBLICATION_REVIEW_DISABLED;
  t.after(() => {
    if (old == null) delete process.env.PUBLICATION_REVIEW_DISABLED;
    else process.env.PUBLICATION_REVIEW_DISABLED = old;
  });
  const samples: unknown[] = [];
  for (const disabled of [true, false]) {
    await t.test(disabled ? "기존 경로" : "비교 활성", async child => {
      const { db, requests } = await postgresFixture(child);
      await db.exec("INSERT INTO source_ingestion_state(source_key,last_success_at_utc) VALUES ('realtime:youtube:one','2020-01-01T00:00:00Z')");
      const { run, fixture } = pipelineFixture();
      fixture.failSummary = false;
      fixture.remaining = 1000;
      fixture.exaEnabled = true;
      process.env.PUBLICATION_REVIEW_DISABLED = disabled ? "1" : "0";
      const result = await run();
      for (const stage of ["beforeSearch", "afterSelection", "leads", "numbers", "exposure"] as const) {
        assert.equal(result.publicationReview[stage].status, disabled ? "disabled" : "ok");
      }
      assert.equal(result.collectionActivity.youtube.windowExceeded, 1);
      assert.equal(result.collectionActivity.youtube.first503, 3);
      assert.doesNotMatch(JSON.stringify(result.publicationReview), /example\.org|Alpina|한글 요약/);
      const cards = (await db.query(
        "SELECT keyword_id, rank, summary_short, summary_short_en, top_source_url FROM keywords ORDER BY rank",
      )).rows;
      assert.equal(cards.length, 20);
      assert.equal(fixture.summaries, 10);
      samples.push(JSON.parse(JSON.stringify({ cards, requests, summaries: fixture.summaries,
        searches: fixture.searchRequests.map(r => [r.plan, r.exaPlan]), health: result.sourceHealth })));
    });
  }
  assert.deepEqual(samples[0], samples[1]);
});
