import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const handler = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

test("legacy public search uses saved sources without importing the collection pipeline", () => {
  assert.match(handler, /await searchKeywordsByText/);
  assert.match(handler, /await getSourcesByKeyword/);
  assert.doesNotMatch(handler, /tavily|exa_source|naver_search|summarize|produceFallback/i);
});
