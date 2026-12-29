import { recordDiagnostic, diagnosticFailure } from "./diagnostics";

export type TavilyFailureKind = "quota" | "rate_limit" | "auth" | "other";

export type SearchTimeRange = "day" | "week" | "month";

/** 정상 응답이지만 결과가 없는 것(ok + 빈 배열)과, 호출 자체가 실패한 것을 구분한다. */
export type TavilySearchResponse =
  | { readonly status: "ok"; readonly results: readonly TavilySearchResult[] }
  | { readonly status: "failed" }
  | { readonly status: "unknown_delivery" };

// 키 번호는 1부터 시작한다. 계정별 속도 제한의 독립성이 확인되지 않으면
// 기존 대기 원장 0번에 전체 키가 함께 지킬 종료 시각을 보관한다.
export const TAVILY_SHARED_COOLDOWN = 0;

interface TavilySearchResult {
  readonly title: string;
  readonly url: string;
  readonly content?: string;
  readonly publishedDate?: string;
}

export function parsePositiveIntEnv(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

export function resolveTavilyApiKeys(
  env?: { readonly TAVILY_API_KEY?: string; readonly TAVILY_API_KEYS?: string }
): string[] {
  const source = env ?? {
    TAVILY_API_KEY: process.env.TAVILY_API_KEY,
    TAVILY_API_KEYS: process.env.TAVILY_API_KEYS,
  };
  const keys = [
    ...splitEnvList(source.TAVILY_API_KEY),
    ...splitEnvList(source.TAVILY_API_KEYS),
  ];
  return Array.from(new Set(keys));
}

export function classifyTavilyFailure(error: unknown): TavilyFailureKind {
  const status = getErrorField(error, "status") ?? getErrorField(error, "statusCode") ??
    getErrorField(getErrorField(error, "response"), "status");
  const code = String(getErrorField(error, "code") ?? "").toLowerCase();
  const name = String(getErrorField(error, "name") ?? "").toLowerCase();
  const message = error instanceof Error
    ? error.message.toLowerCase()
    : String(getErrorField(error, "message") ?? error ?? "").toLowerCase();
  const combined = `${code} ${name} ${message}`;

  // @tavily/core는 detail.error가 있으면 본문 문구만, 없으면 "432 Error: …"를 던진다.
  const http = Number(status ?? message.match(/^(\d{3}) error:/)?.[1]);
  if (http === 429) return "rate_limit";
  if (http === 401 || http === 403 || /unauthori[sz]ed|invalid api key|forbidden/.test(combined)) return "auth";
  if (http === 432) return "quota";
  if (
    combined.includes("rate limit") ||
    combined.includes("ratelimit") ||
    combined.includes("too many requests") ||
    combined.includes("excessive requests") ||
    combined.includes("throttl")
  ) {
    return "rate_limit";
  }
  // 'deadline exceeded' 같은 일시 장애로 키를 하루 동안 비활성화하지 않는다.
  if (
    combined.includes("usage limit") ||
    combined.includes("quota") ||
    combined.includes("credit") ||
    combined.includes("billing")
  ) {
    return "quota";
  }
  return "other";
}

function splitEnvList(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getErrorField(error: unknown, key: string): unknown {
  if (error && typeof error === "object" && key in error) {
    return Reflect.get(error, key);
  }
  return undefined;
}

export interface CheckedKey {
  readonly apiKey: string;
  readonly ordinal: number;
  readonly remaining: number;
}

interface SearchOptions {
  readonly maxResults: number;
  readonly timeRange: SearchTimeRange;
  readonly includeDomains?: readonly string[];
}

export type TavilyPool = ReturnType<typeof createTavilyPool>;
export type Pause = (ordinal: number, until: Date) => Promise<void>;

function retryAfter(value: string | null, now: number) {
  if (!value) return 0;
  const until = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isSafeInteger(until) && until < 8.64e15 ? until : 0;
}

export function pauseUntil(kind: TavilyFailureKind, retry: string | null) {
  const now = new Date();
  const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const minutes = parsePositiveIntEnv(process.env.TAVILY_RATE_LIMIT_COOLDOWN_MINUTES, 15, 1, 1440);
  const hours = parsePositiveIntEnv(process.env.TAVILY_QUOTA_COOLDOWN_HOURS, 24, 1, 744);
  const until = kind === "rate_limit" ? now.getTime() + minutes * 60_000
    : Math.min(nextMonth, now.getTime() + hours * 3_600_000);
  return new Date(Math.max(until, retryAfter(retry, now.getTime())));
}

function parseResults(data: unknown): TavilySearchResult[] {
  const rows = getErrorField(data, "results");
  if (!Array.isArray(rows)) throw new Error("Invalid search response");
  return rows.flatMap((row) => {
    if (!row || typeof row.url !== "string" || !/^https?:\/\//i.test(row.url)) return [];
    return [{
      url: row.url,
      title: typeof row.title === "string" ? row.title : "",
      content: typeof row.content === "string" ? row.content : undefined,
      publishedDate: typeof row.published_date === "string" ? row.published_date : undefined,
    }];
  });
}

/** 확인한 키만 사용한다. 같은 회차의 병렬 요청은 한 키에 한 번씩 차례로 보내
 * 소진·인증 오류를 받은 직후부터 대기 중인 요청도 모두 다음 키를 사용한다. */
export function createTavilyPool(keys: readonly CheckedKey[], pause: Pause) {
  const maxAttempts = parsePositiveIntEnv(process.env.TAVILY_MAX_KEY_ATTEMPTS, 2, 1, 10);
  const states = keys.filter(k => k.remaining > 0).map(k => ({
    ...k, queue: Promise.resolve(), attempts: 0, successes: 0, stopped: false,
  }));
  const canSearch = () => states.some(state => !state.stopped && state.remaining > 0);
  const stats = () => states.map(({ ordinal, attempts, successes, stopped }) =>
    ({ ordinal, attempts, successes, stopped }));
  async function search(query: string, options: SearchOptions): Promise<TavilySearchResponse> {
    let tried = 0;
    for (const state of states) {
      if (tried >= maxAttempts) break;
      const previous = state.queue;
      let release!: () => void;
      state.queue = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
        if (state.stopped || state.remaining <= 0) continue;
        tried++;
        state.attempts++;
        state.remaining--;
        const start = Date.now();
        // SDK에서 유실되는 상태·Retry-After를 유지한다. 응답 전문과 키는 기록하지 않는다.
        const res = await fetch("https://api.tavily.com/search", {
          method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
          headers: { Authorization: `Bearer ${state.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            query, search_depth: "basic", max_results: Math.min(20, options.maxResults),
            time_range: options.timeRange, include_images: false,
            ...(options.includeDomains ? { include_domains: options.includeDomains } : {}),
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const kind = classifyTavilyFailure({ status: res.status,
            message: body?.detail?.error ?? body?.detail ?? body?.error ?? "" });
          const outcome = kind === "auth" || kind === "other" ? "http_error" : kind;
          recordDiagnostic("search_tavily", outcome, { requestCount: 1, maxHttpStatus: res.status, durationMs: Date.now() - start });
          console.warn(`[tavily] keySlot=${state.ordinal} outcome=${kind} http=${res.status}`);
          if (kind === "other") {
            if (res.status >= 500) state.stopped = true;
            return { status: "failed" };
          }
          const shared = kind === "rate_limit";
          if (shared) {
            for (const key of states) key.stopped = true;
          } else {
            state.stopped = true;
          }
          const until = pauseUntil(kind, res.headers.get("retry-after"));
          await pause(shared ? TAVILY_SHARED_COOLDOWN : state.ordinal, until)
            .catch(() => console.warn("[tavily] pause storage unavailable"));
          if (shared) return { status: "failed" };
          continue;
        }
        const results = parseResults(await res.json());
        state.successes++;
        recordDiagnostic("search_tavily", results.length ? "ok" : "empty", {
          requestCount: 1, outputCount: results.length, durationMs: Date.now() - start,
        });
        return { status: "ok", results };
      } catch (error) {
        // 통신 실패 요청은 처리 여부를 확신할 수 없으므로 같은 요청을 다른 키로 반복하지 않는다.
        state.stopped = true;
        recordDiagnostic("search_tavily", diagnosticFailure(error), { requestCount: 1 });
        return { status: "unknown_delivery" };
      } finally {
        release();
      }
    }
    if (!tried) recordDiagnostic("search_tavily", "skipped");
    return { status: "failed" };
  }
  return { search, stats, canSearch };
}
