import assert from "node:assert/strict";
import test from "node:test";
import { knownPublicationTime, publicationDateHealth } from "./source_publication_time";
import { scoreSourcePriority } from "./tavily_source_selection";
import type { TavilySource } from "./tavily";

test("source dates must already be known at the original collection time", () => {
  const collected = new Date("2026-12-03T06:24:47+09:00");
  const valid = "2026-12-02T21:24:47.000Z";
  assert.equal(knownPublicationTime(valid, collected), valid);
  assert.equal(knownPublicationTime(new Date(valid), collected), valid);
  for (const value of [null, "", "invalid", "2026-12-01", "2026-12-03T00:00:00Z"]) {
    assert.equal(knownPublicationTime(value, collected), null);
  }
});

test("only dated sources inside the past 72 hours get the priority bonus", (t) => {
  const now = Date.parse("2026-12-02T21:24:47.000Z");
  t.mock.method(Date, "now", () => now);
  const source: TavilySource = { type: "social", title: "Example", snippet: "",
    domain: "example.com", url: "https://example.com/story", imageUrl: null, publishedAt: null };
  const score = (publishedAt: string | null) => scoreSourcePriority({ ...source, publishedAt }, "Example");
  const baseline = score(null);
  for (const delta of [0, -72 * 3600000]) {
    assert.equal(score(new Date(now + delta).toISOString()), baseline + 0.3);
  }
  for (const value of ["invalid", "2026-12-02", new Date(now + 1).toISOString(), new Date(now - 72 * 3600000 - 1).toISOString()]) {
    assert.equal(score(value), baseline);
  }
});

test("publication times require a real date, time and explicit timezone", () => {
  const observed = "2026-12-03T00:00:00Z";
  for (const value of ["Wed, 02 Dec 2026 21:24:47 GMT", "Thu, 3 Dec 2026 06:24:47 +0900",
    "2026-12-02 21:24:47+00", "2026-12-03T06:24:47+0900", "2026-12-02T21:24:47.000000Z"]) {
    assert.equal(knownPublicationTime(value, observed), "2026-12-02T21:24:47.000Z", value);
  }
  for (const value of ["2026-12-02 21:24:47", "2026-12-02T21:24:47", "2026-02-30T00:00:00Z",
    "Wed, 31 Feb 2026 00:00:00 GMT", "2026-12-02 21:24:47+24:00", "20261202", "2026/12/02", "2026-12-02Z"]) {
    assert.equal(knownPublicationTime(value, observed), null, value);
  }
});

test("publication reports aggregate unknown dates without retaining raw provider strings", () => {
  const report = publicationDateHealth([
    { provider: "origin", published_at_utc: "2026-12-02T21:24:47Z" },
    { provider: "tavily", published_at_utc: null },
    { provider: "naver", published_at_utc: null },
    { provider: "other value", published_at_utc: null },
  ]);
  assert.equal(report.total, 4);
  assert.equal(report.missing, 3);
  assert.deepEqual(report.byProvider.tavily, { total: 1, missing: 1 });
  assert.deepEqual(report.byProvider.origin, { total: 1, missing: 0 });
  assert.equal(report.byProvider.other.missing, 1);
  assert.equal(JSON.stringify(report).includes("other value"), false);
});
