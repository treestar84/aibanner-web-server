import assert from "node:assert/strict";
import test from "node:test";
import { reviewExposure, type History } from "./exposure_review";

const now = new Date("2026-12-31T00:00:00Z");
const first = { url: "https://news.example/one" };
const second = { url: "https://news.example/two" };
const k = {
  keyword_id: "codex", keyword: "Codex", summary_short: "세션 기록을 볼 수 있습니다.",
  summary_short_en: "Session logs are available.", rank: 4, top_source_url: first.url,
  top_source_title: "Codex launches logs", top_source_title_ko: null,
};
const prior = { ...k, rank: 1, snapshot_id: "prior" };
const current = { keyword: k, sources: [first, second] };
const work = new Map([[k.keyword_id, { stored: { keyword: prior, originalSources: [second, first] } }]]);
const history: History = {
  snapshots: [{ snapshot_id: "prior", updated_at_utc: "2026-12-30T00:00:00Z" }],
  top: [[prior]], work,
};

test("24-hour exposure ignores rank, URL tracking and evidence order", () => {
  const before = structuredClone(history);
  const row = { keyword: { ...k, top_source_url: first.url + "?utm_medium=feed" }, sources: [first, second] };
  assert.deepEqual(reviewExposure([row], now, history).continued, [4]);
  assert.deepEqual(history, before);
  assert.deepEqual(reviewExposure([current], new Date(+now + 1), history).noPrior, [4]);
  assert.deepEqual(reviewExposure([current], now, { ...history, work: new Map() }).unavailable, [4]);
});

test("new copy, changed lead and changed evidence are separate from a new announcement", () => {
  assert.deepEqual(reviewExposure([{ ...current, keyword: { ...k, summary_short_en: "New text" } }],
    now, history).copyChanged, [4]);
  assert.deepEqual(reviewExposure([{ ...current, keyword: { ...k, top_source_url: second.url } }],
    now, history).leadChanged, [4]);
  assert.deepEqual(reviewExposure([{ ...current, sources: [first] }], now, history).evidenceChanged, [4]);
  assert.deepEqual(reviewExposure([{ ...current, sources: [first, { url: "https://news.example/" }] }],
    now, history).unavailable, [4]);
});

test("only the nearest previous top-ten entry counts, regardless of row order", () => {
  const newest = { ...prior, snapshot_id: "newest", summary_short: "새 요약" };
  const ordered = { ...history, top: [[prior], [newest]], snapshots: [
    ...history.snapshots, { snapshot_id: "newest", updated_at_utc: "2026-12-30T23:59:59Z" },
  ] };
  assert.deepEqual(reviewExposure([current], now, ordered).copyChanged, [4]);
  assert.deepEqual(reviewExposure([current], now, { ...ordered, top: ordered.top.toReversed() }).copyChanged, [4]);
  assert.deepEqual(reviewExposure([current], now, {
    ...ordered, top: [[{ ...newest, rank: 11 }]],
  }).noPrior, [4]);
});
