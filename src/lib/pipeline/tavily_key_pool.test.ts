import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyTavilyFailure,
  resolveTavilyApiKeys,
} from "@/lib/pipeline/tavily";

test("resolveTavilyApiKeys preserves primary key order and de-duplicates fallback keys", () => {
  assert.deepEqual(
    resolveTavilyApiKeys({
      TAVILY_API_KEY: "primary",
      TAVILY_API_KEYS: "fallback-a, fallback-b\nprimary,, fallback-a",
    }),
    ["primary", "fallback-a", "fallback-b"]
  );
});

test("resolveTavilyApiKeys supports only the legacy single-key env", () => {
  assert.deepEqual(
    resolveTavilyApiKeys({
      TAVILY_API_KEY: "legacy-key",
      TAVILY_API_KEYS: undefined,
    }),
    ["legacy-key"]
  );
});

test("classifyTavilyFailure detects quota and rate-limit failures", () => {
  assert.equal(
    classifyTavilyFailure(new Error("Monthly API credits quota exceeded")),
    "quota"
  );
  assert.equal(
    classifyTavilyFailure({ status: 429, message: "Too many requests" }),
    "rate_limit"
  );
  assert.equal(
    classifyTavilyFailure({ statusCode: "429", message: "slow down" }),
    "rate_limit"
  );
  assert.equal(classifyTavilyFailure(new Error("socket hang up")), "other");
});

test("Tavily SDK가 상태 코드를 생략해도 계정과 키의 사용 한도를 판별한다", () => {
  for (const error of [
    new Error("This request exceeds your plan's set usage limit"),
    new Error("This request exceeds this API key’s set usage limit"),
    new Error("432 Error: {}"),
    { status: 432 }, { response: { status: 432 } },
  ]) {
    assert.equal(classifyTavilyFailure(error), "quota");
  }
});

test("분당 제한과 일시 장애를 장기 사용 한도 소진으로 처리하지 않는다", () => {
  for (const error of [
    new Error("Rate limit exceeded"), new Error("429 Error: {}"),
    new Error("Blocked due to excessive requests"),
    { status: 429, message: "Request quota exceeded" },
  ]) {
    assert.equal(classifyTavilyFailure(error), "rate_limit");
  }
  for (const message of ["Request deadline exceeded", "Insufficient input", "Flex tier capacity exceeded"]) {
    assert.equal(classifyTavilyFailure(new Error(message)), "other");
  }
});

import { createTavilyPool } from "./tavily_client_pool";
import { collectSources } from "./tavily";
import { allocateSearches, createExaReservation } from "./search_budget";

test("9개 주제를 동시에 검색해도 소진된 키를 반복 호출하거나 대체 예산을 초과하지 않는다", async (t) => {
  const names = ["EXA_API_KEY","NAVER_CLIENT_ID","NAVER_CLIENT_SECRET","TAVILY_MAX_KEY_ATTEMPTS"];
  for (const name of names) {
    const old = process.env[name];
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
    delete process.env[name];
  }
  process.env.EXA_API_KEY = "test-exa";
  const options = { timeRange: "day" as const, maxResults: 20 };
  const log: string[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => { log.push(a.join(" ")); });
  const ids = ["fixture-secret-a", "fixture-secret-b"];
  const calls = [0,0,0];
  const pauses: number[] = [];
  let status = 432;
  let both = false;
  t.mock.method(global, "fetch", async (url: string, init: RequestInit) => {
    if (url === "https://api.exa.ai/search") {
      calls[2]++;
      return Response.json({ results: [] });
    }
    assert.equal(url, "https://api.tavily.com/search");
    const id = ids.indexOf(new Headers(init.headers).get("authorization")!.slice(7));
    assert.ok(id >= 0);
    calls[id]++;
    await Promise.resolve();
    if (status && (id === 0 || both)) return Response.json({
      detail: { error: status === 432 ? "This request exceeds your plan's set usage limit" : ids[id] },
    }, { status, headers: { "retry-after": "3600" } });
    return Response.json({ results: [] });
  });
  const pool = (a: number, b: number) => createTavilyPool(ids.map((apiKey, index) =>
    ({ apiKey, ordinal: index + 1, remaining: [a,b][index] })), async (ordinal, until) => {
    if (status === 429) assert.ok(until.getTime() >= Date.now() + 3599_000);
    pauses.push(ordinal);
  });
  async function run(a = 100, b = 100) {
    calls.fill(0);
    pauses.length = 0;
    const shared = pool(a,b);
    const needs = Array.from({length: 9}, (_,i) => ({ keywordId: "q" + i, originDomainCount: 1 }));
    const plans = allocateSearches(needs, 18);
    const exaPlans = allocateSearches(needs, 10);
    const reserveExa = createExaReservation(async () => true);
    await Promise.all(needs.map(({keywordId}) => collectSources(keywordId, undefined, {
      plan: plans.get(keywordId), pool: shared, exaPlan: exaPlans.get(keywordId), reserveExa,
    })));
    return calls.slice();
  }
  assert.deepEqual(await run(0), [0,18,0]);
  for (status of [432,401,403]) {
    assert.deepEqual(await run(), [1,18,0]);
    assert.deepEqual(pauses, [1]);
  }
  // 429는 여러 키가 하나의 분당 한도를 공유할 수 있다. 다음 회차도 공통 대기한다.
  status = 429;
  assert.deepEqual(await run(), [1,0,10]);
  assert.deepEqual(pauses, [0]);
  status = 432;
  both = true;
  assert.deepEqual(await run(), [1,1,10]);
  assert.deepEqual(pauses, [1,2]);
  status = 0;
  assert.deepEqual(await run(), [18,0,0]);
  assert.deepEqual(await run(3), [3,15,0]);
  assert.deepEqual(await run(0,0), [0,0,10]);
  assert.ok(!log.some(line => line.includes("fixture-secret")));
  assert.equal((await pool(1,0).search("example", options)).status,"ok");
});
