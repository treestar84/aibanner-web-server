import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { collectSources } from "./tavily";
import { createTavilyPool } from "./tavily_client_pool";
import { createExaReservation, FULL_SEARCH, NO_SEARCH } from "./search_budget";
import { withModelUsage } from "./model_usage";

const context = {
  keyword: "Tool Kit", aliases: [], articles: [{
    title: "Tool Kit release", domain: "example.org", url: "https://example.org/source",
    snippet: "", excerpt: "", publishedAt: null, tier: "P1_CONTEXT",
  }],
};

function fixture(t: TestContext, onModel?: () => Response | void) {
  for (const name of ["OPENAI_API_KEY", "EXA_API_KEY", "NAVER_CLIENT_ID", "NAVER_CLIENT_SECRET", "OPENAI_BASE_URL"]) {
    const original = process.env[name];
    t.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
    delete process.env[name];
  }
  process.env.OPENAI_API_KEY = "fake-model";
  process.env.EXA_API_KEY = "fake-search";
  const sent: string[] = [];
  let failure = 0;
  const queries: string[] = [];
  t.mock.method(global, "fetch", async (input: RequestInfo, init: RequestInit) => {
    const url = String(input);
    if (url === "https://api.openai.com/v1/chat/completions") {
      sent.push("model");
      return onModel?.() ?? Response.json({
        model: "gpt-4o-mini", usage: { prompt_tokens: 10, completion_tokens: 4 },
        choices: [{ message: { content: '{"event_summary":"launch","disambiguation_terms":["update"]}' } }],
      });
    }
    const provider = url === "https://api.tavily.com/search" ? "tavily"
      : url === "https://api.exa.ai/search" ? "exa" : "unknown";
    sent.push(provider);
    queries.push(JSON.parse(String(init.body)).query);
    if (provider === "tavily" && failure) {
      if (failure < 0) throw new TypeError("connection lost");
      return Response.json({}, { status: failure });
    }
    return Response.json({ results: [] });
  });
  const pool = createTavilyPool([{ apiKey: "fixture", ordinal: 1, remaining: 20 }], async () => {});
  return { sent, queries, pool, reject: (status: number) => { failure = status; } };
}

test("모든 검색이 차단되면 검색어 생성 없이 원문을 유지한다", async t => {
  const { sent, pool } = fixture(t);
  const { modelUsage } = await withModelUsage(async () => {
    for (const options of [
      {}, { plan: NO_SEARCH, pool }, { exaPlan: NO_SEARCH, reserveExa: async () => true },
      { reserveExa: async () => false },
      { reserveExa: createExaReservation(async () => { throw new Error("offline"); }) },
    ]) {
      const sources = await collectSources(context.keyword, context, options);
      assert.deepEqual(Object.values(sources).flat().map(item => item.provider), ["origin"]);
    }
    delete process.env.EXA_API_KEY;
    await collectSources(context.keyword, context, { reserveExa: async () => true });
    return {};
  });
  assert.deepEqual(sent, []);
  assert.equal(modelUsage.requests, 0);
});

test("두 검색이 승인돼도 같은 주제의 검색어 생성은 한 번만 한다", async t => {
  const { sent, queries } = fixture(t);
  let grants = 0;
  const reserveExa = async () => { sent.push("check"); return ++grants <= 2; };
  await collectSources(context.keyword, context, { plan: FULL_SEARCH, reserveExa });
  assert.deepEqual(sent, ["check", "check", "model", "exa", "exa"]);
  assert.deepEqual(queries, ['"Tool Kit" update', '"Tool Kit" update']);
  sent.length = 0;
  await collectSources(context.keyword, context, { plan: FULL_SEARCH, reserveExa });
  assert.deepEqual(sent, ["check", "check"]);
});

test("남은 Exa 한 건을 여러 주제가 경합해도 승인된 검색만 모델을 사용한다", async t => {
  const { sent } = fixture(t);
  let reserved = 0;
  const reserveExa = createExaReservation(async () => ++reserved <= 1);
  await Promise.all(Array.from({ length: 9 }, () => collectSources(context.keyword, context, { reserveExa })));
  assert.deepEqual(sent, ["model", "exa"]);
});

test("Tavily 중도 소진 이후 검색 불가능한 다음 주제는 모델도 중단한다", async t => {
  const { sent, pool, reject } = fixture(t);
  reject(432);
  const options = { pool, reserveExa: async () => false };
  await collectSources(context.keyword, context, options);
  await collectSources(context.keyword, context, options);
  assert.deepEqual(sent, ["model", "tavily"]);
});

test("Tavily의 전송 결과를 잃으면 같은 요청을 대체 검색으로 다시 보내지 않는다", async t => {
  const { sent, pool, reject } = fixture(t);
  reject(-1);
  await collectSources(context.keyword, context, {
    plan: { broad: true, community: false }, pool, reserveExa: async () => true,
  });
  assert.deepEqual(sent, ["model", "tavily"]);
});

test("Tavily 빈 결과는 Exa를 예약하지 않고 두 범위에 검색어 생성 한 번만 사용한다", async t => {
  const { sent, pool, queries } = fixture(t);
  let reservations = 0;
  await collectSources(context.keyword, context, { pool, reserveExa: async () => { reservations++; return true; } });
  assert.equal(reservations, 0);
  assert.deepEqual(sent, ["model", "tavily", "tavily"]);
  assert.deepEqual(queries, ['"Tool Kit" update', '"Tool Kit" update']);
});

test("UTC 월이 바뀐 뒤에는 이전 예약으로 모델과 검색을 시작하지 않는다", async t => {
  const { sent } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 31, 23, 59, 59) });
  await collectSources(context.keyword, context, {
    plan: { broad: true, community: false },
    reserveExa: async () => { t.mock.timers.tick(2000); return true; },
  });
  assert.deepEqual(sent, []);
});

test("모델 처리 중 UTC 월이 바뀌면 이전 예약을 다음 달 검색에 쓰지 않는다", async t => {
  const { sent } = fixture(t, () => t.mock.timers.tick(2000));
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 31, 23, 59, 59) });
  await collectSources(context.keyword, context, {
    plan: { broad: true, community: false }, reserveExa: async () => true,
  });
  assert.deepEqual(sent, ["model"]);
});

test("선택 모델 한도 오류는 해당 회차 안에서만 대기하고 검색은 기본 검색어로 계속한다", async t => {
  const { sent, pool, queries } = fixture(t, () => Response.json({
    error: { code: "insufficient_quota", message: "hidden-body" },
  }, { status: 429, headers: { "retry-after-ms": "1" } }));
  const options = { pool, plan: { broad: true, community: false } };
  const search = () => collectSources(context.keyword, context, options);
  const { modelUsage } = await withModelUsage(async () => {
    await search();
    await search();
    return {};
  });
  assert.equal(modelUsage.requests, 1);
  assert.equal(modelUsage.failuresByReason.quota, 1);
  assert.equal(modelUsage.transport.http429, 1);
  assert.equal(modelUsage.transport.retries, 0);
  await withModelUsage(async () => { await search(); return {}; });
  delete process.env.OPENAI_API_KEY;
  await search();
  assert.deepEqual(sent, ["model", "tavily", "tavily", "model", "tavily", "tavily"]);
  assert.deepEqual(queries, Array(4).fill('"Tool Kit"'));
});
