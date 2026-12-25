import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateSearches,
  calculateRunCredits,
  FALLBACK_RUN_CREDITS,
  FULL_SEARCH,
  measureRunsPerDay,
  NO_SEARCH,
  sumRemainingCredits,
} from "./search_budget";

const usage = (planUsage: number, planLimit: number, keyUsage = planUsage, keyLimit: number | null = null) => ({
  key: { usage: keyUsage, limit: keyLimit },
  account: { plan_usage: planUsage, plan_limit: planLimit },
});

test("같은 계정의 키는 한도를 한 번만 센다", () => {
  assert.equal(sumRemainingCredits([usage(300, 1000), usage(300, 1000)]), 700);
  assert.equal(sumRemainingCredits([usage(300, 1000), usage(900, 1000)]), 800);
  assert.equal(sumRemainingCredits([usage(300, 1000, 90, 100)]), 10);
  assert.equal(sumRemainingCredits([usage(1200, 1000)]), 0);
  assert.equal(sumRemainingCredits([{}]), null);
});

test("남은 한도를 남은 회차로 나눈다", () => {
  const monthStart = new Date("2026-12-01T00:00:00Z");
  // (1000 - 40) ÷ (31일 × 2회) × 1.25 = 19.4
  assert.equal(calculateRunCredits({ remaining: 1000, now: monthStart, runsPerDay: 2 }), 19);
  assert.equal(calculateRunCredits({ remaining: 200, now: monthStart, runsPerDay: 2 }), 3);
  assert.equal(calculateRunCredits({ remaining: 40, now: monthStart, runsPerDay: 2 }), 0);
  assert.equal(calculateRunCredits({ remaining: null, now: monthStart, runsPerDay: 2 }), FALLBACK_RUN_CREDITS);
});

test("매 회차 다 써도 다음 달 1일까지 바닥나지 않는다", () => {
  for (const runsPerDay of [1.2, 4]) {
    let remaining = 1000;
    let starved = 0;
    for (let run = 0; run < 31 * runsPerDay; run++) {
      const now = new Date(Date.UTC(2026, 11, 1) + (run / runsPerDay) * 86_400_000);
      const credits = calculateRunCredits({ remaining, now, runsPerDay });
      if (credits === 0) starved++;
      remaining -= Math.min(credits, 20);
    }
    assert.equal(starved, 0, `하루 ${runsPerDay}회`);
    assert.ok(remaining >= 40, "사용자 검색용 몫은 남는다");
  }
});

test("실제로 돌아간 횟수로 하루 회차를 센다", () => {
  const now = new Date("2026-12-25T00:00:00Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  assert.equal(measureRunsPerDay(Array.from({ length: 14 }, (_, index) => daysAgo(index / 2)), now), 2);
  assert.equal(measureRunsPerDay([daysAgo(30)], now), 1);
  assert.equal(measureRunsPerDay([], now), 1);
});

test("앞 순위부터 한 번씩 나눠 주고, 남으면 두 번째 검색을 준다", () => {
  const needs = ["a", "b", "c"].map((keywordId) => ({ keywordId, originDomainCount: 1 }));
  const plans = allocateSearches(needs, 4);
  assert.deepEqual(plans.get("a"), FULL_SEARCH);
  assert.deepEqual(plans.get("b"), { broad: true, community: false });
  assert.deepEqual(plans.get("c"), { broad: true, community: false });
  assert.deepEqual(allocateSearches(needs, 1).get("c"), NO_SEARCH);
});

test("원본 기사가 넉넉한 소식은 커뮤니티 검색 한 번만 한다", () => {
  const plans = allocateSearches([{ keywordId: "a", originDomainCount: 3 }], 20);
  assert.deepEqual(plans.get("a"), { broad: false, community: true });
});
