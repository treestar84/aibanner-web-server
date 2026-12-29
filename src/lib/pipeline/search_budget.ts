import {
  pauseUntil, resolveTavilyApiKeys, TAVILY_SHARED_COOLDOWN, type CheckedKey, type Pause,
} from "./tavily_client_pool";
import { recordDiagnostic, diagnosticFailure } from "./diagnostics";

const DAY_MS = 86_400_000;
const RESERVED_CREDITS = 40;
const BURST_FACTOR = 1.25;
const SUFFICIENT_ORIGIN_DOMAINS = 3;

interface Usage {
  usage?: number;
  limit?: number | null;
}
interface TavilyUsageResponse {
  readonly key?: Usage;
  readonly workspace?: Usage;
  readonly account?: {
    readonly current_plan?: string;
    readonly plan_usage?: number;
    readonly plan_limit?: number | null;
    readonly paygo_usage?: number;
    readonly paygo_limit?: number | null;
  };
}

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** 종량제와 미확인 잔액은 가용 예산에서 제외한다. null 한도는 키별 제한이 없는 경우다. */
export function remainingCredits(response: TavilyUsageResponse): number | null {
  const account = response?.account;
  if (!account || !valid(account.plan_usage) || !valid(account.plan_limit) ||
      !/^(researcher|free)$/i.test(account.current_plan ?? "") ||
      !valid(account.paygo_usage) || account.paygo_usage > 0 || !response.key) return null;
  // 사용량이 아직 0이어도 종량제 한도가 명시된 키로는 요청하지 않는다.
  // 무료 응답의 null이나 구형 응답의 누락은 추가 크레딧으로 합산하지 않는다.
  if (account.paygo_limit != null && account.paygo_limit !== 0) return null;
  let remaining = Math.min(account.plan_limit, 1000) - account.plan_usage;
  for (const scope of [response.key, response.workspace]) {
    if (scope === undefined) continue;
    if (!scope || !valid(scope.usage)) return null;
    if (scope.limit === null) continue;
    if (!valid(scope.limit)) return null;
    remaining = Math.min(remaining, scope.limit - scope.usage);
  }
  return Math.max(0, remaining);
}

/** 조직 ID가 없는 사용량 응답으로 계정 수를 추정하지 않는다. 확인된 최대 잔량만 배분하되
 * 키의 실제 순서는 그대로 유지한다. 1번이 소진된 뒤에도 2번의 포함량이 남으면 계속 쓴다. */
export async function checkTavilyCredits(
  paused: ReadonlySet<number>,
  keys = resolveTavilyApiKeys(),
  pause?: Pause,
): Promise<{ available: CheckedKey[]; remaining: number | null; eligibility: string[] }> {
  let sharedPause = paused.has(TAVILY_SHARED_COOLDOWN);
  const isPaused = (ordinal: number) => sharedPause || paused.has(ordinal);
  const candidates = keys.map((apiKey, i) => ({ apiKey, ordinal: i + 1 }))
    .filter(k => !isPaused(k.ordinal));
  const startedAt = Date.now();
  const result = await Promise.all(candidates.map(async ({ apiKey, ordinal }) => {
    try {
      const response = await fetch("https://api.tavily.com/usage", {
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        if (response.status === 429) {
          // 다른 키의 잔량 조회가 먼저 끝났어도 이 회차에는 전체 키로 검색하지 않는다.
          sharedPause = true;
          const until = pauseUntil("rate_limit", response.headers.get("retry-after"));
          await pause?.(TAVILY_SHARED_COOLDOWN, until)
            .catch(() => console.warn("[tavily] pause storage unavailable"));
        }
        await response.body?.cancel();
        recordDiagnostic("tavily_usage", "http_error", { maxHttpStatus: response.status });
        return null;
      }
      const remaining = remainingCredits(await response.json());
      return remaining === null ? null : { apiKey, ordinal, remaining };
    } catch (error) {
      recordDiagnostic("tavily_usage", diagnosticFailure(error));
      return null;
    }
  }));
  const checked = sharedPause ? [] : result.filter((item): item is CheckedKey => item !== null);
  const available = checked.filter(k => k.remaining > 0);
  const remaining = !sharedPause && !checked.length && candidates.length
    ? null : Math.max(0, ...checked.map(k => k.remaining));
  recordDiagnostic("search_budget", remaining === null ? "failure" : "ok", {
    requestCount: candidates.length, outputCount: available.length,
    skippedCount: keys.length - available.length, durationMs: Date.now() - startedAt,
  });
  const eligibility = keys.map((_, i) => {
    const key = checked.find(k => k.ordinal === i + 1);
    return isPaused(i + 1) ? "paused" : !key ? "unverified" : key.remaining ? "ready" : "empty";
  });
  console.log("[search] eligibility", eligibility);
  return { available, remaining, eligibility };
}

export function calculateRunCredits({ remaining, now, runsPerDay }: {
  remaining: number | null; now: Date; runsPerDay: number;
}): number {
  if (remaining === null || !valid(remaining) || !Number.isFinite(runsPerDay) || runsPerDay < 1) return 0;
  const usable = remaining - RESERVED_CREDITS;
  if (usable <= 0) return 0;
  const resetAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const runsLeft = Math.max(1, ((resetAt - now.getTime()) / DAY_MS) * runsPerDay);
  return Math.max(1, Math.floor(Math.min(usable, (usable / runsLeft) * BURST_FACTOR)));
}

/** 무료 전용 팀의 월 사용 상한. 1,200회는 auto 기본 요금 기준 월 8.40달러다. */
export const EXA_SEARCHES_PER_RUN = 10;
export const EXA_SEARCHES_PER_MONTH = 1200;

export function createExaReservation(reserve: () => Promise<boolean>) {
  let attempts = 0;
  return async () => {
    if (attempts >= EXA_SEARCHES_PER_RUN) return false;
    attempts++;
    try {
      return await reserve();
    } catch {
      recordDiagnostic("search_budget", "failure");
      return false;
    }
  };
}

export interface SearchPlan {
  /** 뉴스·공식 글·한국 자료를 넓게 찾는 검색 1회 */
  readonly broad: boolean;
  /** 커뮤니티·영상·논문·코드 저장소에서만 찾는 검색 1회 */
  readonly community: boolean;
}

export const FULL_SEARCH: SearchPlan = { broad: true, community: true };
export const NO_SEARCH: SearchPlan = { broad: false, community: false };

export interface SearchNeed {
  readonly keywordId: string;
  readonly originDomainCount: number;
}

/**
 * 순위 순서대로 먼저 모두에게 한 번씩, 남으면 두 번째 검색을 나눠 준다.
 * 원본 기사가 이미 넉넉한 소식은 커뮤니티 검색 한 번이면 된다.
 */
export function allocateSearches(
  needs: readonly SearchNeed[],
  credits: number
): Map<string, SearchPlan> {
  const plans = new Map<string, SearchPlan>();
  let left = credits;
  const lacksNews = (need: SearchNeed) => need.originDomainCount < SUFFICIENT_ORIGIN_DOMAINS;

  for (const need of needs) {
    if (left <= 0) {
      plans.set(need.keywordId, NO_SEARCH);
      continue;
    }
    plans.set(need.keywordId, lacksNews(need) ? { broad: true, community: false } : { broad: false, community: true });
    left -= 1;
  }
  for (const need of needs) {
    if (left <= 0) break;
    if (!lacksNews(need)) continue;
    plans.set(need.keywordId, FULL_SEARCH);
    left -= 1;
  }
  return plans;
}
