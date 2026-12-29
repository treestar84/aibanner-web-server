import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateSearches,
  calculateRunCredits,
  checkTavilyCredits, createExaReservation,
  FULL_SEARCH,
  NO_SEARCH,
  remainingCredits,
} from "./search_budget";

const usage = (planUsage: number, keyUsage = planUsage, keyLimit: number | null = null) => ({
  key: { usage: keyUsage, limit: keyLimit },
  account: { current_plan: "Researcher", paygo_usage: 0, plan_usage: planUsage, plan_limit: 1000 },
});

test("종량제·미확인 사용량을 배제하고 확인된 한도 중 최소값을 사용한다", () => {
  assert.equal(remainingCredits(usage(300)), 700);
  for (const paygo_limit of [null, 0]) {
    assert.equal(remainingCredits({ ...usage(300), account: { ...usage(300).account, paygo_limit } }), 700);
  }
  assert.equal(remainingCredits(usage(300, 90, 100)), 10);
  assert.equal(remainingCredits({ ...usage(300), workspace: { usage: 97, limit: 100 } }), 3);
  assert.equal(remainingCredits(usage(1200)), 0);
  assert.equal(remainingCredits({}), null);
  for (const extra of [{ current_plan: "other" }, { plan_usage: NaN }, { plan_limit: null }, { paygo_usage: 3 }, { paygo_limit: 100 }, { paygo_limit: -1 }]) {
    assert.equal(remainingCredits({ ...usage(0), account: { ...usage(0).account, ...extra } }), null);
  }
});

test("한 키의 조회 실패·소진·일시 정지와 같은 수치의 별개 키를 구분한다", async t => {
  const keys = ["key-a", "key-b"];
  const stats = [4, 4];
  const calls: number[] = [];
  t.mock.method(global, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.tavily.com/usage");
    const index = keys.indexOf(new Headers(init.headers).get("Authorization")!.slice(7));
    calls.push(index);
    return stats[index] === -1 ? Response.json({}, { status: 503 }) : Response.json(usage(stats[index]));
  });
  async function check(a: number, b: number, paused: number[] = []) {
    stats.splice(0, 2, a, b);
    const { available, remaining } = await checkTavilyCredits(new Set(paused), keys);
    return [available.map(k => k.ordinal), remaining];
  }
  assert.deepEqual(await check(4, 4), [[1,2], 996]);
  assert.deepEqual(await check(4, 5), [[1,2], 996]);
  assert.deepEqual(await check(-1, 4), [[2], 996]);
  assert.deepEqual(await check(1000, 4), [[2], 996]);
  assert.deepEqual(await check(1000, 1000), [[], 0]);
  assert.deepEqual(await check(-1, -1), [[], null]);
  calls.length = 0;
  assert.deepEqual(await check(4, 4, [1]), [[2], 996]);
  assert.deepEqual(calls, [1]);
  calls.length = 0;
  assert.deepEqual(await check(4, 4, [0]), [[], 0]);
  assert.deepEqual(calls, []);
});

test("대체 검색은 동시 요청도 회차당 10회, 저장 실패 시 0회다", async () => {
  let calls = 0;
  const take = createExaReservation(async () => ++calls > 0);
  assert.equal((await Promise.all(Array.from({ length: 36 }, take))).filter(Boolean).length, 10);
  assert.equal(calls, 10);
  assert.equal(await createExaReservation(async () => { throw Error("offline"); })(), false);
});

test("남은 한도를 남은 회차로 나눈다", () => {
  const monthStart = new Date("2026-12-01T00:00:00Z");
  // (1000 - 40) ÷ (31일 × 2회) × 1.25 = 19.4
  assert.equal(calculateRunCredits({ remaining: 1000, now: monthStart, runsPerDay: 2 }), 19);
  assert.equal(calculateRunCredits({ remaining: 200, now: monthStart, runsPerDay: 2 }), 3);
  assert.equal(calculateRunCredits({ remaining: 40, now: monthStart, runsPerDay: 2 }), 0);
  assert.equal(calculateRunCredits({ remaining: null, now: monthStart, runsPerDay: 2 }), 0);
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

test("잔량 조회 중 429는 병렬로 통과한 키도 보류하고 공통 대기 시간을 저장한다", async t => {
  const before = Date.now();
  const pauses: number[] = [];
  let resumeAt = 0;
  let calls = 0;
  t.mock.method(global, "fetch", async () => ++calls === 1
    ? Response.json({}, { status: 429, headers: { "retry-after": "3600" } })
    : Response.json(usage(4)));
  const check = await checkTavilyCredits(new Set(), ["a", "b"], async (ordinal, until) => {
    pauses.push(ordinal);
    resumeAt = until.getTime();
  });
  assert.deepEqual(pauses, [0]);
  assert.ok(resumeAt >= before + 3600_000);
  assert.deepEqual(check.eligibility, ["paused", "paused"]);
  assert.deepEqual(check.available, []);
  assert.equal(check.remaining, 0);
});
