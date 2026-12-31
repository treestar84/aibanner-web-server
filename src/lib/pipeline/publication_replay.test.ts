import assert from "node:assert/strict";
import test from "node:test";
import { publicationMetrics } from "./publication_metrics";
import { replayEditions, type Edition } from "./publication_replay";

function edition(snapshot_id: string, time: string): Edition {
  const url = "https://news.example/item";
  return { snapshot_id, updated_at_utc: time, entries: [{
    protected: false,
    keyword: { snapshot_id, keyword_id: "codex", keyword: "Codex", rank: 3,
      top_source_title: "Codex adds a feature", top_source_title_ko: null, top_source_url: url,
      summary_short: "새 기능이 추가되었습니다.", summary_short_en: "New feature." },
    sources: [{ title: "Codex adds a feature", domain: "news.example", url, type: "news", snippet: null,
      published_at_utc: null, provider: "tavily" }],
  }] };
}

test("past data replay is deterministic, bounded to complete ranks and contains no text", () => {
  const previous = edition("prior", "2026-12-30T22:00:00Z");
  const now = edition("current", "2026-12-31T01:00:00Z");
  const stats = replayEditions([now, previous]);
  assert.deepEqual(stats, replayEditions([previous, now]));
  assert.deepEqual(stats[0].exposure.noPrior, [3]);
  assert.deepEqual(stats[1].exposure.continued, [3]);
  assert.doesNotMatch(JSON.stringify(stats), /https|prior|news\.example|codex|New feature/);
  assert.throws(() => replayEditions([now, now]));
  assert.throws(() => replayEditions([{ ...previous, entries: [...now.entries, ...now.entries] }]));
});

test("old, malformed or missing usage is not zero and extra metadata cannot leak", () => {
  assert.equal(publicationMetrics(null), null);
  const yt = { attempts: 19, retried: 0, first503: 0, retryHttpOk: 0, recovered: 0, retryDeferred: 0,
    retryDelayMs: 0, timedOut: 0, neverStarted: 0, emptyFeed: 0, noRecent: 0, fullPages: 0,
    possibleTruncation: 0, channel: "sensitive" };
  const record = { unrelated: "sensitive", collectionActivity: { youtube: yt },
    searchHealth: { exaReserved: 2, exaDenied: 0, tavily: [{ ordinal: 2, attempts: 4, successes: 3, key: "sensitive" }] },
    publicationReview: { version: 1, beforeSearch: { status: "disabled", error: "sensitive" } } };
  assert.equal(publicationMetrics(record)?.recoveredFraction, null);
  assert.equal(publicationMetrics(record)?.publicationReview?.beforeSearch, null);
  assert.equal(publicationMetrics(record)?.searchHealth?.tavily[0].successes, 3);
  assert.doesNotMatch(JSON.stringify(publicationMetrics(record)), /sensitive/);
  const sample = (retried: number, recovered: number) =>
    publicationMetrics({ collectionActivity: { youtube: { ...yt, retried, recovered } } });
  assert.equal(sample(4, 1)?.recoveredFraction, 0.25);
  assert.equal(sample(4, 0)?.recoveredFraction, 0);
  assert.equal(sample(1, 2)?.recoveredFraction, null);
  assert.equal(sample(-1, 0)?.collectionActivity?.youtube, null);
});
