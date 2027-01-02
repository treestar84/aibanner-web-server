import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import ts from "typescript";

// Render the actual server pages with a read-only fixture repository. An
// unexpected DB import/function fails immediately; tests never load credentials.
const require = createRequire(import.meta.url);
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const notFoundError = new Error("NEXT_NOT_FOUND");
const snapshot = {
  pipeline_mode: "realtime", snapshot_id: "fixture-snapshot", updated_at_utc: "2026-10-23T00:00:00Z",
  next_update_at_utc: "2026-10-23T06:00:00Z",
};
const keywords = Array.from({ length: 10 }, (_, index) => ({
  snapshot_id: snapshot.snapshot_id, keyword_id: `keyword-${index + 1}`,
  snapshot_updated_at_utc: snapshot.updated_at_utc,
  keyword: `English ${index + 1}`, keyword_ko: index === 1 ? "" : `소식 ${index + 1}`,
  rank: index + 1, delta_rank: index - 2, is_new: index === 0,
  summary_short: `요약 ${index + 1}`, top_source_domain: "example.com",
  top_source_image_url: index === 1 ? null : "https://example.com/image.png",
  view_count: 100 - index,
}));
const pick = {
  id: 7, enabled: true, title_ko: "편집자의 글", body_ko: "편집자의 글\n첫 문단\n\n둘째 문단  \n",
  image_url: "https://example.com/pick.png", author_label: "편집자",
  link_url: "https://example.com/original", link_domain: "example.com",
};

type RouteProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ lang?: string; from?: string | string[]; snapshotId?: string | string[] }>;
};
type PageModule = {
  default: (props?: RouteProps) => Promise<ReactElement>;
  revalidate: number;
  generateMetadata: (props: Pick<RouteProps, "params"> & Partial<Pick<RouteProps, "searchParams">>) =>
    Promise<{ title: string; description?: string; openGraph?: { description?: string } }>;
};

function pageHarness(overrides: Record<string, unknown> = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const values: Record<string, unknown> = {
    getLatestSnapshotWithKeywords: snapshot, getTopKeywords: keywords,
    getPublicKeywordForPage: keywords[0], getSourcesByKeyword: [],
    getHotKeywords: keywords, getActiveManualKeywordIds: new Set(),
    listExpertPicks: [pick], getExpertPickById: pick, ...overrides,
  };
  const db = Object.fromEntries(Object.entries(values).map(([name, value]) => [name,
    async (...args: unknown[]) => { calls.push({ name, args }); return value; },
  ]));
  const cache = new Map<string, unknown>();

  function load(file: string): unknown {
    if (cache.has(file)) return cache.get(file);
    const testModule = { exports: {} };
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const localRequire = (id: string): unknown => {
      if (id === "@/lib/db/queries") return db;
      if (id.startsWith("@/lib/db/")) throw new Error(`Unexpected database dependency: ${id}`);
      if (id.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
      if (id === "next/link") return { __esModule: true, default: (props: Record<string, unknown>) => {
        const attributes = { ...props };
        delete attributes.prefetch;
        return createElement("a", attributes);
      } };
      if (id === "next/image") return { __esModule: true, default: (props: Record<string, unknown>) => createElement("img", props) };
      if (id === "next/navigation") return { notFound: () => { throw notFoundError; } };
      if (id.startsWith("@/app/_components/")) return load(resolve(appRoot, "_components", `${id.split("/").at(-1)}.tsx`));
      if (id.startsWith("@/")) return require(resolve(appRoot, "..", `${id.slice(2)}.ts`));
      return require(id);
    };
    runInNewContext(source, { module: testModule, exports: testModule.exports, require: localRequire, process }, { filename: file });
    cache.set(file, testModule.exports);
    return testModule.exports;
  }
  return {
    calls,
    page: (route: string) => load(resolve(appRoot, route.startsWith("en/") ? "" : "(ko)", route, "page.tsx")) as PageModule,
    async html(route: string, id = "keyword-1", from?: string | string[], snapshotId?: string | string[], lang?: string) {
      const page = this.page(route);
      return renderToStaticMarkup(await page.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ from, snapshotId, lang }) }));
    },
  };
}

test("public trend page preserves query limit, order, fallbacks and all detail destinations", async () => {
  const h = pageHarness();
  const html = await h.html("app");
  assert.deepEqual(h.calls, [
    { name: "getLatestSnapshotWithKeywords", args: [] },
    { name: "getTopKeywords", args: [snapshot.snapshot_id, 10] },
  ]);
  assert.equal(h.page("app").revalidate, 120);
  let previous = -1;
  for (const kw of keywords) {
    const position = html.indexOf(`href="/k/${kw.keyword_id}?snapshotId=${snapshot.snapshot_id}"`);
    assert.ok(position > previous);
    previous = position;
    assert.ok(html.includes(kw.keyword_ko || kw.keyword));
    assert.ok(html.includes(kw.summary_short));
  }
  assert.match(html, /NEW/);
  assert.match(html, /▲1/);
  assert.match(html, /▼1/);
  assert.match(html, /class="deltaStill"/);
  assert.equal((html.match(/class="rank"/g) ?? []).length, 10);
  assert.equal((html.match(/class="trendLink"/g) ?? []).length, 10);
});

test("empty snapshots do not trigger additional keyword reads", async () => {
  for (const route of ["app", "burning"]) {
    const h = pageHarness({ getLatestSnapshotWithKeywords: null });
    assert.match(await h.html(route), /아직/);
    assert.equal(h.calls.length, 1);
  }
});

test("keyword detail preserves source groups, external URLs, metadata and burning return route", async () => {
  const sources = ["news", "social", "data"].map((type, id) => ({
    id, type, title: `출처 ${type}`, title_ko: null, domain: "example.com",
    url: `https://example.com/${type}`, image_url: "https://example.com/image.png",
    snippet: "출처 요약", published_at_utc: "2026-10-23T00:00:00Z",
  }));
  const h = pageHarness({ getSourcesByKeyword: sources });
  const html = await h.html("k/[id]", "keyword-1", "BURNING");
  assert.deepEqual(h.calls, [
    { name: "getPublicKeywordForPage", args: ["keyword-1", null] },
    { name: "getSourcesByKeyword", args: [snapshot.snapshot_id, "keyword-1"] },
  ]);
  assert.match(html, /href="\/burning" class="back"/);
  for (const label of ["뉴스", "소셜", "데이터"]) assert.ok(html.includes(label));
  for (const source of sources) assert.ok(html.includes(`href="${source.url}" target="_blank" rel="noopener noreferrer"`));
  assert.match(html, /https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.aitrendwidget\.ai_trend_news/);
  const metadata = await h.page("k/[id]").generateMetadata({ params: Promise.resolve({ id: "keyword-1" }) });
  assert.equal(metadata.title, "소식 1 — AI 트렌드");
  assert.equal(h.page("k/[id]").revalidate, 900);
  assert.match(await h.html("k/[id]"), /href="\/app" class="back"/);
});

test("중복된 유입 경로가 있어도 첫 목적지로 돌아가고 본문을 표시한다", async () => {
  const h = pageHarness();
  const html = await h.html("k/[id]", "keyword-1", ["burning", "app"]);
  assert.match(html, /href="\/burning" class="back"/);
  assert.ok(html.includes(keywords[0].summary_short));
  assert.match(await h.html("k/[id]", "keyword-1", []), /href="\/app" class="back"/);
});

test("공유한 회차를 본문과 미리보기에 적용하고 순위 밖에 묶인 소식에는 순위를 붙이지 않는다", async () => {
  const snapshotId = "20261021_1100_KST";
  const earlier = {
    ...keywords[0], snapshot_id: snapshotId, snapshot_updated_at_utc: "2026-10-21T02:00:00Z",
    summary_short: "그날 요약", group_key: "tools",
  };
  const h = pageHarness({ getPublicKeywordForPage: earlier });
  const html = await h.html("k/[id]", "keyword-1", "burning", [snapshotId, "later"]);
  assert.match(html, /그날 요약/);
  assert.match(html, /10월 21일/);
  assert.doesNotMatch(html, /articleRank|NEW/);
  const metadata = await h.page("k/[id]").generateMetadata({
    params: Promise.resolve({ id: "keyword-1" }), searchParams: Promise.resolve({ snapshotId }),
  });
  assert.equal(metadata.description, "그날 요약");
  assert.deepEqual(h.calls, [
    { name: "getPublicKeywordForPage", args: ["keyword-1", snapshotId] },
    { name: "getSourcesByKeyword", args: [snapshotId, "keyword-1"] },
    { name: "getPublicKeywordForPage", args: ["keyword-1", snapshotId] },
  ]);
});

test("존재하지 않는 회차와 빈 회차는 같은 키워드의 다른 시점으로 바꾸지 않는다", async () => {
  const h = pageHarness({ getPublicKeywordForPage: null });
  for (const value of ["", " ", "not-found"]) {
    await assert.rejects(h.html("k/[id]", "keyword-1", undefined, value), (e) => e === notFoundError);
  }
  assert.deepEqual(h.calls, [{ name: "getPublicKeywordForPage", args: ["keyword-1", "not-found"] }]);
});

test("기간이 지난 수동 키워드는 목록과 본문, 미리보기에서 동시에 숨긴다", async () => {
  const active = { ...keywords[0], keyword_id: "manual_realtime_active" };
  const expired = { ...keywords[1], keyword_id: "manual_realtime_expired" };
  const h = pageHarness({
    getTopKeywords: [active, expired, keywords[2]], getActiveManualKeywordIds: new Set([active.keyword_id]),
    getPublicKeywordForPage: active,
  });
  const html = await h.html("app");
  assert.ok(html.includes(active.keyword_id));
  assert.ok(html.includes(keywords[2].keyword_id));
  assert.ok(!html.includes(expired.keyword_id));
  assert.match(await h.html("k/[id]", active.keyword_id), /소식 1/);
  await assert.rejects(h.html("k/[id]", expired.keyword_id), (e) => e === notFoundError);
  const metadata = await h.page("k/[id]").generateMetadata({ params: Promise.resolve({ id: expired.keyword_id }) });
  assert.equal(metadata.title, "AI 트렌드 위젯");
  assert.ok(!h.calls.some((call) => call.args[0] === expired.keyword_id));
});

test("15분 넘게 지난 예정 시각을 다음 업데이트로 안내하지 않는다", async () => {
  const next = (ms: number) => pageHarness({
    getLatestSnapshotWithKeywords: { ...snapshot, next_update_at_utc: new Date(Date.now() + ms).toISOString() },
  }).html("app");
  assert.match(await next(900_000), /다음 업데이트 예정/);
  assert.match(await next(-60_000), /새 소식을 준비하고 있습니다/);
  const late = await next(-901_000);
  assert.match(late, /업데이트가 늦어지고 있습니다/);
  assert.doesNotMatch(late, /다음 업데이트 예정/);
});

test("missing keywords stay 404; missing sources retain their empty state", async () => {
  const h = pageHarness({ getPublicKeywordForPage: null });
  await assert.rejects(h.html("k/[id]"), (error) => error === notFoundError);
  assert.equal(h.calls.length, 1);
  assert.match(await pageHarness().html("k/[id]"), /이 회차에 표시할 출처가 없습니다/);
});

test("burning preserves lifecycle bounds, query limits and encoded return links", async () => {
  const previous = process.env.RETENTION_KEYWORD_VIEW_DAYS;
  process.env.RETENTION_KEYWORD_VIEW_DAYS = "3";
  try {
    const h = pageHarness({ getHotKeywords: [{ ...keywords[0], keyword_id: "한글 / 키워드", snapshot_id: "older" }] });
    const html = await h.html("burning");
    assert.deepEqual(h.calls, [
      { name: "getLatestSnapshotWithKeywords", args: ["realtime"] },
      { name: "getHotKeywords", args: [3, 100, 10, "realtime"] },
      { name: "getActiveManualKeywordIds", args: ["realtime"] },
    ]);
    assert.ok(html.includes(`/k/${encodeURIComponent("한글 / 키워드")}?from=burning&amp;snapshotId=older`));
    assert.match(html, /100/);
    assert.equal(h.page("burning").revalidate, 60);
    process.env.RETENTION_KEYWORD_VIEW_DAYS = "8";
    const empty = pageHarness({ getHotKeywords: [] });
    assert.match(await empty.html("burning"), /최근 8일 조회 데이터/);
    assert.deepEqual(empty.calls[1].args, [8, 100, 10, "realtime"]);
  } finally {
    if (previous === undefined) delete process.env.RETENTION_KEYWORD_VIEW_DAYS;
    else process.env.RETENTION_KEYWORD_VIEW_DAYS = previous;
  }
});

test("expert list preserves enabled-only limit and detail destinations", async () => {
  const h = pageHarness();
  const html = await h.html("expert-picks");
  assert.deepEqual(h.calls, [{ name: "listExpertPicks", args: [true, 50] }]);
  assert.match(html, /href="\/expert-picks\/7"/);
  assert.ok(html.includes(pick.title_ko));
  assert.equal(h.page("expert-picks").revalidate, 60);
  assert.match(await pageHarness({ listExpertPicks: [] }).html("expert-picks"), /아직 등록된 전문가픽이 없습니다/);
});

test("burning still excludes expired manual keywords and caps the visible list at 30", async () => {
  const activeId = "manual_realtime_active";
  const expiredId = "manual_realtime_expired";
  const h = pageHarness({
    getHotKeywords: [
      { ...keywords[0], keyword_id: activeId },
      { ...keywords[0], keyword_id: expiredId },
      ...Array.from({ length: 40 }, (_, index) => ({ ...keywords[0], keyword_id: `visible-${index}` })),
    ],
    getActiveManualKeywordIds: new Set([activeId]),
  });
  const html = await h.html("burning");
  assert.ok(html.includes(`/k/${activeId}?from=burning`));
  assert.ok(!html.includes(`/k/${expiredId}?from=burning`));
  assert.equal((html.match(/\?from=burning/g) ?? []).length, 30);
});

test("expert article preserves exact body whitespace and original link", async () => {
  const h = pageHarness();
  const html = await h.html("expert-picks/[id]", "7");
  assert.deepEqual(h.calls, [{ name: "getExpertPickById", args: [7] }]);
  assert.ok(html.includes('class="articleBody">첫 문단\n\n둘째 문단  \n</p>'));
  assert.ok(html.includes(`href="${pick.link_url}" target="_blank" rel="noopener noreferrer"`));
  assert.equal(h.page("expert-picks/[id]").revalidate, 900);
  for (const item of [null, { ...pick, enabled: false }]) {
    await assert.rejects(pageHarness({ getExpertPickById: item }).html("expert-picks/[id]", "7"), (error) => error === notFoundError);
  }
  const invalid = pageHarness();
  await assert.rejects(invalid.html("expert-picks/[id]", "invalid"), (error) => error === notFoundError);
  assert.equal(invalid.calls.length, 0);
});

test("English shared previews and article text use the same localized edition", async () => {
  const row = {
    ...keywords[0], snapshot_id: "earlier", keyword_en: "English edition",
    summary_short_en: "Previously published summary",
  };
  const h = pageHarness({ getPublicKeywordForPage: row });
  const html = await h.html("k/[id]", row.keyword_id, "burning", row.snapshot_id, "en");
  const meta = await h.page("k/[id]").generateMetadata({
    params: Promise.resolve({ id: row.keyword_id }),
    searchParams: Promise.resolve({ snapshotId: row.snapshot_id, lang: "en" }),
  });
  assert.match(html, /lang="en"/);
  assert.ok(html.includes(row.keyword_en) && html.includes(row.summary_short_en));
  assert.ok(!html.includes(row.summary_short));
  assert.ok(meta.title.includes(row.keyword_en));
  assert.equal(meta.description, row.summary_short_en);
  assert.equal(meta.openGraph?.description, row.summary_short_en);
  assert.deepEqual(h.calls.filter(c => c.name === "getPublicKeywordForPage").map(c => c.args), [
    [row.keyword_id, row.snapshot_id], [row.keyword_id, row.snapshot_id],
  ]);
});

test("English index and popular pages retain the snapshot, ranking and English navigation", async () => {
  const data = keywords.map(kw => ({...kw, keyword_en: kw.keyword, summary_short_en: "Current summary"}));
  const h = pageHarness({getTopKeywords: data, getHotKeywords: data});
  for (const route of ["en/app", "en/burning"]) {
    const html = await h.html(route);
    assert.ok(html.includes("English 1"));
    for (const path of ["contact", "news", "privacy"]) {
      assert.ok(html.includes('href="https://vibenow-app.vercel.app/en/' + path + '" rel="noreferrer"'));
    }
    assert.doesNotMatch(html, /[가-힣]/);
    for (const section of ["app", "burning", "expert-picks"]) {
      assert.ok(html.includes('href="/en/' + section + '"'));
    }
    assert.ok(html.includes("snapshotId=fixture-snapshot&amp;lang=en"));
    assert.equal(h.page(route).revalidate, h.page(route.slice(3)).revalidate);
  }
  assert.ok((await h.html("en/app")).includes("Current summary"));
  assert.ok((await pageHarness().html("en/app")).includes("English summary unavailable"));
  assert.ok(!(await h.html("app")).includes("/en/app"));
});

test("English articles and missing content never advertise Korean navigation", async () => {
  const row = {...keywords[0], keyword_en: "English", summary_short_en: "Summary"};
  const h = pageHarness({getPublicKeywordForPage: row});
  const article = await h.html("en/k/[id]", row.keyword_id, "burning", row.snapshot_id);
  assert.doesNotMatch(article, /[가-힣]/);
  assert.match(article, /href="\/en\/burning" class="back"/);
  assert.match(article, /Check Google Play/);
  assert.match(article, /availability varies by country/);
  assert.ok(article.includes("com.aitrendwidget.ai_trend_news&amp;hl=en"));
  assert.ok(!article.includes("&amp;gl="));
  const empty = pageHarness({getLatestSnapshotWithKeywords:null});
  for (const route of ["en/app", "en/burning"]) {
    assert.doesNotMatch(await empty.html(route), /[가-힣]/);
  }
  const missing = pageHarness({getPublicKeywordForPage: null});
  await assert.rejects(missing.html("en/k/[id]", "expired"), (e) => e === notFoundError);
});

test("English editor listings and previews only expose complete translations", async () => {
  const translated = {...pick,id:8,title_en:"An editorial",body_en:"English text.",author_label:"VibeNow"};
  const partial = {...pick,title_en:"Draft",body_en:"한국어"};
  const h = pageHarness({listExpertPicks:[pick,partial,translated],getExpertPickById:translated});
  const list = await h.html("en/expert-picks");
  assert.doesNotMatch(list, /[가-힣]|Draft/);
  assert.match(list, /\/en\/expert-picks\/8/);
  assert.doesNotMatch(await h.html("en/expert-picks/[id]","8"), /[가-힣]/);
  const meta = await h.page("en/expert-picks/[id]").generateMetadata({params:Promise.resolve({id:"8"})});
  assert.equal(meta.description, translated.body_en);
  assert.match(await pageHarness().html("en/expert-picks"),/No editor’s picks/);
  await assert.rejects(pageHarness().html("en/expert-picks/[id]", "7"), (e) => e === notFoundError);
});

test("news and editor images omit the referring page and avoid mixed content in both languages", async () => {
  const item = { ...pick, title_en: "Weekly roundup", body_en: "Latest stories" };
  const h = pageHarness({
    listExpertPicks: [item], getExpertPickById: item,
    getSourcesByKeyword: [{ type: "news", domain: "source.example", title: "Original",
      url: "http://source.example/original", image_url: "https://source.example/image.webp" }],
    getTopKeywords: [{ ...keywords[0], top_source_image_url: "http://media.example/image.jpg" }, keywords[2]],
  });
  for (const prefix of ["", "en/"]) {
    for (const route of ["app", "k/[id]", "expert-picks", "expert-picks/[id]"]) {
      const html = await h.html(prefix + route, route.startsWith("expert-") ? "7" : "keyword-1");
      const imgs = html.match(/<img [^>]+>/gi) || [];
      assert.ok(imgs.length, prefix + route);
      assert.ok(imgs.every(tag => /referrerpolicy="no-referrer"/i.test(tag)));
      assert.doesNotMatch(html, /http:\/\/media\.example/);
      if (route === "app") assert.match(html, /\/images\/default-thumbnail\.png/);
      if (route === "k/[id]") assert.match(html, /href="http:\/\/source\.example\/original"/);
    }
  }
});
