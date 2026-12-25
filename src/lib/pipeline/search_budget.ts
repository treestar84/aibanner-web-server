import { resolveTavilyApiKeys } from "./tavily_client_pool";
import { recordDiagnostic, diagnosticFailure } from "./diagnostics";

/**
 * 유료 검색(Tavily) 한도를 한 달 내내 쓸 수 있게 나눠 쓴다.
 *
 * 남은 한도 ÷ 남은 회차로 이번 회차에 쓸 양을 정하므로, 많이 쓴 날 뒤에는 저절로 줄고
 * 적게 쓴 날 뒤에는 늘어난다. 남은 양은 Tavily가 알려 주는 값이라 따로 기록하지 않는다.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 앱 사용자가 직접 검색할 때 쓸 몫. */
const RESERVED_CREDITS = 40;
/** 새 소식이 몰린 회차에는 평균보다 더 쓸 수 있다. 남은 양에 비례하므로 바닥나지는 않는다. */
const BURST_FACTOR = 1.25;
/** 남은 양을 확인하지 못했을 때 한 회차에 쓰는 양. 하루 두 번 돌아도 월 1,000회 안쪽이다. */
export const FALLBACK_RUN_CREDITS = 14;
/** 원본 기사가 이만큼 서로 다른 곳에서 나왔으면 뉴스 검색을 더 하지 않는다. */
const SUFFICIENT_ORIGIN_DOMAINS = 3;

interface TavilyUsageResponse {
  readonly key?: { readonly usage?: number; readonly limit?: number | null };
  readonly account?: { readonly plan_usage?: number; readonly plan_limit?: number | null };
}

function remainingOf(usage: number | undefined, limit: number | null | undefined): number | null {
  if (typeof usage !== "number" || typeof limit !== "number") return null;
  return Math.max(0, limit - usage);
}

/** 같은 계정의 키 여러 개는 한도를 함께 쓴다. 계정 사용량이 같으면 한 계정으로 보고 한 번만 센다. */
export function sumRemainingCredits(responses: readonly TavilyUsageResponse[]): number | null {
  const byAccount = new Map<string, number>();
  responses.forEach((response) => {
    const plan = remainingOf(response.account?.plan_usage, response.account?.plan_limit);
    const key = remainingOf(response.key?.usage, response.key?.limit);
    const known = [plan, key].filter((value): value is number => value !== null);
    if (known.length === 0) return;
    const account = `${response.account?.plan_usage ?? "?"}/${response.account?.plan_limit ?? "?"}`;
    byAccount.set(account, Math.max(byAccount.get(account) ?? 0, Math.min(...known)));
  });
  if (byAccount.size === 0) return null;
  return [...byAccount.values()].reduce((sum, value) => sum + value, 0);
}

/** Tavily에 남은 이번 달 한도. 이 조회는 한도를 쓰지 않는다. 확인하지 못하면 null. */
export async function fetchRemainingCredits(
  apiKeys: readonly string[] = resolveTavilyApiKeys()
): Promise<number | null> {
  if (apiKeys.length === 0) return 0;
  const startedAt = Date.now();
  const settled = await Promise.allSettled(
    apiKeys.map(async (apiKey) => {
      const response = await fetch("https://api.tavily.com/usage", {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as TavilyUsageResponse;
    })
  );
  const responses = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const remaining = sumRemainingCredits(responses);
  const failed = settled.find((result) => result.status === "rejected");
  recordDiagnostic("search_budget", remaining !== null ? "ok" : failed ? diagnosticFailure(failed.reason) : "failure", {
    requestCount: apiKeys.length,
    durationMs: Date.now() - startedAt,
  });
  return remaining;
}

export interface RunCreditInput {
  readonly remaining: number | null;
  readonly now: Date;
  /** 최근에 실제로 하루 몇 번 돌았는지. 예약 시각이 아니라 실적으로 나눈다. */
  readonly runsPerDay: number;
}

/** 한도는 매달 1일(UTC)에 다시 채워진다. */
export function calculateRunCredits({ remaining, now, runsPerDay }: RunCreditInput): number {
  if (remaining === null) return FALLBACK_RUN_CREDITS;
  const usable = remaining - RESERVED_CREDITS;
  if (usable <= 0) return 0;
  const resetAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const runsLeft = Math.max(1, ((resetAt - now.getTime()) / DAY_MS) * Math.max(1, runsPerDay));
  return Math.max(1, Math.floor(Math.min(usable, (usable / runsLeft) * BURST_FACTOR)));
}

export function measureRunsPerDay(runTimes: readonly Date[], now: Date, days = 7): number {
  const recent = runTimes.filter((time) => now.getTime() - time.getTime() <= days * DAY_MS);
  return Math.max(1, recent.length / days);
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
