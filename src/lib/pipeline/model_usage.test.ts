import assert from "node:assert/strict";
import test from "node:test";
import { measureCompletion, safeModelError, withModelUsage } from "./model_usage";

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
