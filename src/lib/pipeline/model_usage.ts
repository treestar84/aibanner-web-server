import { AsyncLocalStorage } from "node:async_hooks";
import { diagnosticFailure } from "./diagnostics";

const totals = () => ({ responses: 0, input: 0, cached: 0, output: 0, missingUsage: 0 });
function counters() {
  return {
    requests: 0, failures: 0, rejected: 0, rateLimited: 0,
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
  const status = error && typeof error === "object" ? Reflect.get(error, "status") : null;
  return {
    kind: diagnosticFailure(error),
    http: Number.isInteger(status) && status >= 400 && status < 600 ? status : null,
  };
}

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
    const { http } = safeModelError(error);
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
