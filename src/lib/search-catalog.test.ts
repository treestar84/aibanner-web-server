import assert from "node:assert/strict";
import test from "node:test";
import type { Keyword } from "./db/queries";
import { createCatalogSearchHandler, literalSearchPattern } from "./search-catalog";

const request = (params: string) =>
  new Request("https://example.test/api/v1/search/catalog?" + params);

test("disabled and invalid catalog searches never run their storage dependency", async () => {
  const forbiddenLookup = async () => assert.fail("unexpected search lookup");
  assert.equal((await createCatalogSearchHandler(() => false, forbiddenLookup)(request("q=AI"))).status, 503);
  const route = createCatalogSearchHandler(() => true, forbiddenLookup);
  for (const query of ["q=%20", "q=x&lang=jp", "q=AI&limit=1.5", "q=AI&limit=11", "q=" + "x".repeat(121)]) {
    assert.equal((await route(request(query))).status, 400);
  }
});

test("catalog misses and nameless source coverage are separate from outages", async () => {
  const empty = await createCatalogSearchHandler(() => true, async (query) => {
    assert.equal(query, "AI Tools");
    return { snapshotId: "saved", keyword: null, sources: [] };
  })(request("q=AI%20%20Tools&lang=en"));
  assert.equal(empty.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await empty.json(), { status: "empty", snapshotId: "saved" });

  const keyword = { keyword_id: "AI", keyword: "인공지능", keyword_en: "AI", summary_short: "한국어" } as Keyword;
  const partial = await createCatalogSearchHandler(() => true, async () => ({
    snapshotId: "saved", keyword, sources: [],
  }))(request("q=AI&lang=en"));
  assert.equal(partial.status, 200);
  const data = await partial.json();
  assert.equal(data.status, "partial");
  assert.equal(data.keyword, "AI");
  assert.equal(data.summary, "");

  const unavailable = await createCatalogSearchHandler(() => true, async () => null)(request("q=AI"));
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("retry-after"), "60");
});

test("catalog handles SQL wildcard characters literally inside the search term", () => {
  assert.equal(literalSearchPattern(String.raw`a%_\b`), String.raw`%a\%\_\\b%`);
});

test("catalog diagnostics separate lookup errors without logging the search or provider message", async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(JSON.stringify(args)); });
  const marker = "private-query-value";
  for (const [kind, problem] of [
    ["transport_timeout", { sourceError: new DOMException(marker, "TimeoutError") }],
    ["transport_timeout", { sourceError: new Error(marker, { cause: new DOMException(marker, "TimeoutError") }) }],
    ["transport_timeout", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }],
    ["transport_cancelled", { sourceError: { name: "AbortError" } }],
    ["transport_failure", { sourceError: new Error(marker) }],
    ["statement_cancelled", { code: "57014", detail: marker }],
    ["statement_cancelled", { name: "NeonDbError", cause: { code: "57014" } }],
    ["database_failure", { name: "NeonDbError", message: marker }],
    ["unexpected", new Error(marker)],
  ] as const) {
    let calls = 0;
    const route = createCatalogSearchHandler(() => true, async () => { calls++; throw problem; });
    const response = await route(request("q=" + marker));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "60");
    assert.equal(calls, 1);
    assert.equal((await response.text()).includes(marker), false);
    assert.ok(warnings.at(-1)?.includes(kind), kind);
    assert.match(warnings.at(-1)!, /elapsedMs=\d+/);
    assert.equal(warnings.at(-1)?.includes(marker), false);
  }
  const noData = createCatalogSearchHandler(() => true, async () => null);
  assert.equal((await noData(request("q=" + marker))).status, 503);
  assert.ok(warnings.at(-1)?.includes("no_snapshot"));
  assert.equal(warnings.length, 10);
});
