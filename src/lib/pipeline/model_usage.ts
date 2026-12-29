import { AsyncLocalStorage } from "node:async_hooks";
import { diagnosticFailure } from "./diagnostics";

const totals = () => ({ responses: 0, input: 0, cached: 0, output: 0, missingUsage: 0 });
function counters() {
  return {
    requests: 0, failures: 0, rejected: 0, rateLimited: 0,
    transport: { attempts: 0, retries: 0, replies: 0, http429: 0, noResponse: 0 },
    failuresByReason: { auth: 0, quota: 0, rate_limit: 0, unknown429: 0, transport: 0, other: 0 },
    queryPlanningPaused: false,
    mini: totals(), luna: totals(), other: totals(),
  };
}
const current = new AsyncLocalStorage<ReturnType<typeof counters>>();

type Completion = {
  model?: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_tokens_details?: { cached_tokens?: number | null } | null;
  } | null;
};

export function safeModelError(error: unknown) {
  const kind = diagnosticFailure(error);
  const fields = error && typeof error === "object" ? error : {};
  const status = Reflect.get(fields, "status");
  const http: number | null = Number.isInteger(status) && status >= 400 && status < 600 ? status : null;
  const codes = [Reflect.get(fields, "code"), Reflect.get(fields, "type")];
  const quota = codes.some(code => code === "insufficient_quota" || code === "billing_hard_limit_reached");
  const reason: keyof ReturnType<typeof counters>["failuresByReason"] =
    http === 401 || http === 403 ? "auth"
    : http === 402 || (http === 429 && quota) ? "quota"
    : http === 429 ? (codes.includes("rate_limit_exceeded") ? "rate_limit" : "unknown429")
    : kind === "network_error" || kind === "timeout" ? "transport" : "other";
  return { kind, http, reason };
}

// 선택 기능에만 적용한다. 다른 회차의 모델 호출이나 필수 요약은 차단하지 않는다.
export function queryPlanningPaused() {
  return current.getStore()?.queryPlanningPaused ?? false;
}

export function pauseQueryPlanning() {
  const usage = current.getStore();
  if (usage) usage.queryPlanningPaused = true;
}

// SDK 요청과 실제 HTTP 시도는 다르다. 응답이 없어도 시도는 유지하며 청구 여부를 추정하지 않는다.
export const modelFetch: typeof globalThis.fetch = async (input, init) => {
  const transport = current.getStore()?.transport;
  if (!transport) return globalThis.fetch(input, init);
  transport.attempts++;
  const retry = new Headers(init?.headers).get("x-stainless-retry-count");
  if (Number(retry) > 0) transport.retries++;
  try {
    const response = await globalThis.fetch(input, init);
    transport.replies++;
    if (response.status === 429) transport.http429++;
    return response;
  } catch (error) {
    transport.noResponse++;
    throw error;
  }
};

/** Count SDK calls once. No request, response content, arbitrary model IDs or errors leave this scope. */
export async function measureCompletion<T extends Completion>(pending: PromiseLike<T>): Promise<T> {
  const usage = current.getStore();
  if (!usage) return pending;
  usage.requests++;
  let result: T;
  try {
    result = await pending;
  } catch (error) {
    usage.failures++;
    const { http, reason } = safeModelError(error);
    usage.failuresByReason[reason]++;
    // 기존 rateLimited는 상태 코드 429의 합계로 유지한다.
    if (http === 429) usage.rateLimited++;
    if (http === 401 || http === 403) usage.rejected++;
    throw error;
  }
  const model = result?.model ?? "";
  const group = /^gpt-4o-mini(?:-\d|$)/.test(model) ? usage.mini
    : /^gpt-6-luna(?:-\d|$)/.test(model) ? usage.luna : usage.other;
  group.responses++;
  const input = result?.usage?.prompt_tokens;
  const output = result?.usage?.completion_tokens;
  const cached = result?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (count(input) && count(output) && count(cached) && cached <= input) {
    group.input += input;
    group.cached += cached;
    group.output += output;
  } else {
    group.missingUsage++;
  }
  return result;
}

export async function withModelUsage<T extends object>(work: () => Promise<T>) {
  const modelUsage = counters();
  try {
    return { ...await current.run(modelUsage, work), modelUsage };
  } finally {
    console.info("[snapshot] model usage", JSON.stringify(modelUsage));
  }
}
