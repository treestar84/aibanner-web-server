import assert from "node:assert/strict";
import test from "node:test";
import { loadKeywordSparklines, type KeywordDailyCount } from "./keyword-sparkline";

const now = new Date("2026-10-19T04:30:00Z");

test("current-day snapshots produce a chart even when no archival daily stats exist", async () => {
  const result = await loadKeywordSparklines(["deepseek"], async (range) => {
    assert.equal(range.startInclusive, "2026-10-13T00:00:00.000Z");
    assert.equal(range.endExclusive, "2026-10-20T00:00:00.000Z");
    return [{ keyword_id: "deepseek", stat_date: "2026-10-19", appearance_count: 2 }];
  }, 7, now);
  assert.deepEqual(result.get("deepseek"), [0, 0, 0, 0, 0, 0, 2]);
});

test("missing calendar days remain zero and rows are ordered chronologically", async () => {
  const rows: KeywordDailyCount[] = [
    { keyword_id: "a", stat_date: "2026-10-19", appearance_count: 3 },
    { keyword_id: "a", stat_date: "2026-10-13", appearance_count: 1 },
    { keyword_id: "a", stat_date: "2026-10-16", appearance_count: 2 },
  ];
  const result = await loadKeywordSparklines(["a"], async () => rows, 7, now);
  assert.deepEqual(result.get("a"), [1, 0, 0, 2, 0, 0, 3]);
});

test("old archival dates, future dates and unrelated keyword rows do not enter the chart", async () => {
  const result = await loadKeywordSparklines(["a"], async () => [
    { keyword_id: "a", stat_date: "2026-03-24", appearance_count: 100 },
    { keyword_id: "a", stat_date: "2026-10-12", appearance_count: 10 },
    { keyword_id: "a", stat_date: "2026-10-20", appearance_count: 10 },
    { keyword_id: "other", stat_date: "2026-10-19", appearance_count: 10 },
  ], 7, now);
  assert.deepEqual(result.get("a"), []);
});

test("bundle details use one read for all unique keyword IDs", async () => {
  let calls = 0;
  const result = await loadKeywordSparklines(["a", "b", "a", ""], async (range) => {
    calls++;
    assert.deepEqual(range.keywordIds, ["a", "b"]);
    return [{ keyword_id: "a", stat_date: "2026-10-19", appearance_count: 1 }];
  }, 7, now);
  assert.equal(calls, 1);
  assert.deepEqual(result.get("a"), [0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(result.get("b"), []);
});

test("empty keyword selection never queries the database", async () => {
  const result = await loadKeywordSparklines([], async () => {
    assert.fail("empty selection must not query");
  }, 7, now);
  assert.equal(result.size, 0);
});

test("UTC window stays correct across local midnight and month boundaries", async () => {
  const result = await loadKeywordSparklines(["a"], async (range) => {
    assert.equal(range.startInclusive, "2026-09-24T00:00:00.000Z");
    assert.equal(range.endExclusive, "2026-10-01T00:00:00.000Z");
    return [{ keyword_id: "a", stat_date: "2026-09-30", appearance_count: 1 }];
  }, 7, new Date("2026-10-01T08:59:59+09:00"));
  assert.deepEqual(result.get("a"), [0, 0, 0, 0, 0, 0, 1]);
});

test("read failures propagate instead of inventing a zero-valued history", async () => {
  await assert.rejects(loadKeywordSparklines(["a"], async () => {
    throw new Error("database unavailable");
  }, 7, now), /database unavailable/);
});
