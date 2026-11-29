import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const queriesSource = readFileSync(
  new URL("./keyword-search-interest.ts", import.meta.url),
  "utf8",
);

test("getKeywordSearchInterestFetchedSince filters on fetched_at, not interest_date", () => {
  const fn = queriesSource.match(
    /export async function getKeywordSearchInterestFetchedSince[\s\S]*?\n}\n/,
  );
  assert.ok(fn, "getKeywordSearchInterestFetchedSince not found");
  assert.match(fn![0], /FROM keyword_search_interest/);
  assert.match(
    fn![0],
    /keyword_text = ANY\(/,
    "must look the whole candidate batch up in one round trip",
  );
  assert.match(
    fn![0],
    /fetched_at >= /,
    "'오늘 이미 조회했는가'는 값이 가리키는 날짜(interest_date)가 아니라 실제 호출 시각(fetched_at)으로 판단해야 한다",
  );
  assert.match(
    fn![0],
    /if \(keywords\.length === 0\) return new Map\(\)/,
    "empty batch must short-circuit instead of issuing a query",
  );
});

test("upsertKeywordSearchInterest re-stamps fetched_at on conflict so the cache window moves", () => {
  const fn = queriesSource.match(
    /export async function upsertKeywordSearchInterest[\s\S]*?\n}\n/,
  );
  assert.ok(fn, "upsertKeywordSearchInterest not found");
  assert.match(fn![0], /INSERT INTO keyword_search_interest/);
  assert.match(
    fn![0],
    /ON CONFLICT \(keyword_text, interest_date\) DO UPDATE/,
    "same-day re-fetches must update in place, not error out",
  );
  assert.match(fn![0], /ratio = EXCLUDED\.ratio/);
  assert.match(
    fn![0],
    /fetched_at = now\(\)/,
    "fetched_at을 갱신하지 않으면 캐시 히트 판정이 영원히 과거에 머문다",
  );
  assert.match(
    fn![0],
    /if \(rows\.length === 0\) return/,
    "empty row batch must short-circuit instead of issuing a query",
  );
});
