import test from "node:test";
import assert from "node:assert/strict";

import type { RssItem } from "./rss";
import type { NormalizedKeyword } from "@/lib/pipeline/keywords";
import { calculateScore } from "@/lib/pipeline/scoring";

function buildKeyword(
  overrides: Partial<NormalizedKeyword["candidates"]> = {}
): NormalizedKeyword {
  return {
    keywordId: "composer_2_by_cursor",
    keyword: "Composer 2 by Cursor",
    aliases: [],
    candidates: {
      text: "Composer 2 by Cursor",
      count: 1,
      domains: new Set(["producthunt.com"]),
      matchedItems: new Set([0]),
      latestAt: new Date("2026-03-20T08:00:00.000Z"),
      tier: "P1_CONTEXT",
      domainBonus: 0,
      authorityOverride: 0,
      ...overrides,
    },
  };
}

test("calculateScore uses weighted domain bonus for frequency", () => {
  const score = calculateScore(buildKeyword({ domainBonus: 2 }), {
    now: new Date("2026-03-20T08:00:00.000Z"),
  });

  assert.equal(score.frequency, 0.3);
});

test("calculateScore prefers authority override over base tier score", () => {
  const score = calculateScore(buildKeyword({ authorityOverride: 0.9 }), {
    now: new Date("2026-03-20T08:00:00.000Z"),
  });

  assert.equal(score.authority, 0.9);
});

test("future or invalid candidates receive recency only from valid matching articles", () => {
  const now = new Date("2026-12-02T21:24:00Z");
  const future = new Date("2026-12-03T00:00:00Z");
  const past = new Date(now.getTime() - 9 * 3600000);
  const article = (publishedAt: Date): RssItem => ({
    title: "AI", link: "https://example.com/news", summary: "", feedTitle: "Example",
    sourceDomain: "example.com", tier: "P1_CONTEXT", lang: "en", publishedAt,
  });
  for (const latestAt of [future, new Date(NaN)]) {
    const candidate = buildKeyword({ latestAt, matchedItems: new Set([0, 1]) });
    assert.equal(calculateScore(candidate, { now }).recency, 0);
    const sourceItems = [article(future), article(past), article(now)];
    assert.equal(calculateScore(candidate, { now, sourceItems }).recency, 0.5);
  }
});
