import assert from "node:assert/strict";
import test from "node:test";
import OpenAI from "openai";
import { measureCompletion, modelFetch, safeModelError, withModelUsage } from "./model_usage";

test("동시 회차의 토큰 집계는 격리하고 응답·프롬프트·키를 남기지 않는다", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => lines.push(JSON.stringify(args)));
  const response = {
    model: "gpt-4o-mini-2024-07-18", choices: [{ text: "private-body" }],
    usage: { prompt_tokens: 28, prompt_tokens_details: { cached_tokens: 15 }, completion_tokens: 6 },
  };
  const error = Object.assign(new Error("private-body secret-token"), { status: 429 });
  const [first, second] = await Promise.all([
    withModelUsage(async () => {
      const out = await measureCompletion(Promise.resolve(response));
      assert.equal(out, response);
      await assert.rejects(measureCompletion(Promise.reject(error)), e => e === error);
      await measureCompletion(Promise.resolve({ model: "gpt-6-luna" }));
      return { ok: true };
    }),
    withModelUsage(async () => {
      await measureCompletion(Promise.resolve({ ...response, model: "private-body" }));
      return {};
    }),
  ]);
  assert.deepEqual(first.modelUsage.mini, { responses: 1, input: 28, cached: 15, output: 6, missingUsage: 0 });
  assert.equal(first.modelUsage.luna.missingUsage, 1);
  assert.equal(first.modelUsage.requests, 3);
  assert.equal(first.modelUsage.failures, 1);
  assert.equal(first.modelUsage.rateLimited, 1);
  assert.equal(second.modelUsage.requests, 1);
  assert.equal(second.modelUsage.mini.input, 0);
  assert.equal(second.modelUsage.other.output, 6);
  assert.equal(safeModelError(error).http, 429);
  assert.doesNotMatch(JSON.stringify([first, second, safeModelError(error), lines]), /private-body|secret-token/);
});

test("회차 실패 시에도 사용량을 기록하고 원래 오류를 전달한다", async t => {
  const lines: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => lines.push(String(args.at(-1))));
  const error = Object.assign(new Error("hidden"), { status: 401 });
  await assert.rejects(withModelUsage(() => measureCompletion(Promise.reject(error))), e => e === error);
  const logged = JSON.parse(lines[0]);
  assert.equal(logged.requests, 1);
  assert.equal(logged.rejected, 1);
  assert.equal(logged.failures, 1);
  assert.doesNotMatch(lines.join(" "), /hidden/);
});

test("SDK 재시도를 포함한 실제 전송과 완료된 모델 호출을 구분한다", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(JSON.stringify(args)));
  let sent = 0;
  t.mock.method(global, "fetch", async () => {
    if (++sent === 1) {
      return Response.json({ error: { message: "hidden-error" } }, {
        status: 503, headers: { "retry-after-ms": "1" },
      });
    }
    return Response.json({ model: "gpt-4o-mini", choices: [],
      usage: { prompt_tokens: 8, completion_tokens: 4 } });
  });
  const client = new OpenAI({ apiKey: "hidden-key", fetch: modelFetch, maxRetries: 1 });
  const { modelUsage } = await withModelUsage(async () => {
    await measureCompletion(client.chat.completions.create({
      model: "gpt-4o-mini", messages: [{ role: "user", content: "hidden-prompt" }],
    }));
    return {};
  });
  assert.equal(sent, 2);
  assert.equal(modelUsage.requests, 1);
  assert.equal(modelUsage.mini.input, 8);
  assert.equal(modelUsage.failures, 0);
  assert.deepEqual(modelUsage.transport, {
    attempts: 2, retries: 1, replies: 2, http429: 0, noResponse: 0,
  });
  assert.doesNotMatch(logs.join(" "), /hidden-/);
});

test("전송 오류와 한도·인증 오류를 구분하되 알 수 없는 429는 무리하게 분류하지 않는다", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(JSON.stringify(args)));
  const lost = Object.assign(new TypeError("hidden-message"), { code: "ECONNRESET" });
  t.mock.method(global, "fetch", async () => { throw lost; });
  const { modelUsage } = await withModelUsage(async () => {
    await assert.rejects(measureCompletion(modelFetch("https://example.org").then(() => ({}))), e => e === lost);
    for (const [status, code, reason] of [
      [401, "hidden-id", "auth"], [403, "hidden-id", "auth"], [402, "", "quota"],
      [429, "insufficient_quota", "quota"], [429, "rate_limit_exceeded", "rate_limit"],
      [429, "hidden-id", "unknown429"], [500, "hidden-id", "other"],
    ] as const) {
      const error = Object.assign(new Error("hidden-body"), { status, code });
      assert.equal(safeModelError(error).reason, reason);
      await assert.rejects(measureCompletion(Promise.reject(error)), e => e === error);
    }
    return {};
  });
  assert.deepEqual(modelUsage.transport, {
    attempts: 1, retries: 0, replies: 0, http429: 0, noResponse: 1,
  });
  assert.deepEqual(modelUsage.failuresByReason, {
    auth: 2, quota: 2, rate_limit: 1, unknown429: 1, transport: 1, other: 1,
  });
  assert.doesNotMatch(logs.join(" "), /hidden-/);
});

test("공급자 429의 잔액·지출·사용량 소진을 속도 제한과 별도로 집계한다", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(JSON.stringify(args)));
  const { modelUsage } = await withModelUsage(async () => {
    for (const [code, scope] of [
      ["credit_balance_exhausted", "creditBalance"],
      ["organization_spend_limit_exceeded", "organizationSpend"],
      ["project_spend_limit_exceeded", "projectSpend"],
      ["api_key_spend_limit_exceeded", "keySpend"],
      ["organization_usage_limit_exceeded", "organizationUsage"],
    ]) {
      const error = { status: 429, code, type: "rate_limit_error", message: "private-body" };
      const result = safeModelError(error);
      assert.equal(result.reason, "quota");
      assert.equal(result.quotaScope, scope);
      await assert.rejects(measureCompletion(Promise.reject(error)), e => e === error);
    }
    return {};
  });
  assert.equal(modelUsage.failuresByReason.quota, 5);
  assert.equal(modelUsage.failuresByReason.rate_limit, 0);
  assert.deepEqual(modelUsage.quotaByScope, {
    creditBalance: 1, organizationSpend: 1, projectSpend: 1, keySpend: 1, organizationUsage: 1,
  });
  assert.equal(safeModelError({ status: 429, code: "slow_down" }).reason, "rate_limit");
  assert.equal(safeModelError({ status: 429, type: "rate_limit_error" }).reason, "rate_limit");
  assert.equal(safeModelError({ status: 429, code: "constructor" }).quotaScope, null);
  assert.equal(safeModelError({ status: 500, code: "credit_balance_exhausted" }).quotaScope, null);
  assert.doesNotMatch(logs.join(" "), /private-body|_exceeded|rate_limit_error/);
});
