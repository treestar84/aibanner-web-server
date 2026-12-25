import assert from "node:assert/strict";
import test from "node:test";
import { knownPublicationTime } from "./source_publication_time";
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
