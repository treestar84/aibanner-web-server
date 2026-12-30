import { classifySourceCategory, type PrimaryType } from "./source_category";
import { collectNaverSources } from "./naver_search";
import {
  type TavilyPool,
  parsePositiveIntEnv,
  type SearchTimeRange,
} from "./tavily_client_pool";
export {
  classifyTavilyFailure,
  resolveTavilyApiKeys,
} from "./tavily_client_pool";
import {
  filterRelevantSources,
  scoreSourcePriority,
} from "./tavily_source_selection";
export { isKoreanPreferredSource } from "./tavily_source_selection";
export { scoreSourcePriority } from "./tavily_source_selection";
import { toOriginSources, type EventContext } from "./event_context";
import { buildSearchQueryPlanViaLlm } from "./search_query_plan";
import { filterByEventRelevance } from "./event_relevance_gate";
import { AI_EXCERPT_MAX_CHARS, SNIPPET_MAX_CHARS } from "./snippet_policy";
import { exaSearch, isExaEnabled } from "./exa_source";
import { recordDiagnostic } from "./diagnostics";
import { knownPublicationTime } from "./source_publication_time";
import { FULL_SEARCH, type SearchPlan } from "./search_budget";

// ─── Types ────────────────────────────────────────────────────────────────────

export type SourceType = PrimaryType;

export interface TavilySource {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  imageUrl: string | null;
  publishedAt: string | null;
  type: SourceType;
  provider?: "tavily" | "naver" | "origin" | "exa";
  /** 요약을 쓸 때만 보는 긴 발췌. 화면에 내보내거나 저장하지 않는다. */
  excerpt?: string;
}

// ─── Client / API key pool ───────────────────────────────────────────────────

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const TAVILY_NEWS_RESULTS = parsePositiveIntEnv(
  process.env.TAVILY_NEWS_RESULTS,
  6,
  1,
  12
);
const TAVILY_SOCIAL_RESULTS = parsePositiveIntEnv(
  process.env.TAVILY_SOCIAL_RESULTS,
  6,
  1,
  12
);
const TAVILY_DATA_RESULTS = parsePositiveIntEnv(
  process.env.TAVILY_DATA_RESULTS,
  6,
  1,
  12
);
// 검색 한 번의 요금은 결과 수와 상관없이 1이다. 한 번에 받을 수 있는 최대인 20건을 받는다.
const RESULTS_PER_SEARCH = 20;
const COMMUNITY_AND_DATA_DOMAINS = [
  "reddit.com",
  "threads.net",
  "x.com",
  "dev.to",
  "news.ycombinator.com",
  "lobste.rs",
  "clien.net",
  "velog.io",
  "youtube.com",
  "arxiv.org",
  "github.com",
  "huggingface.co",
];
interface SearchRequest {
  readonly query: () => Promise<string>;
  readonly typeHint: SourceType;
  readonly timeRange: SearchTimeRange;
  readonly includeDomains?: readonly string[];
}

async function fetchByQuery(request: SearchRequest, pool: TavilyPool | undefined, allowExa: boolean, reserve?: () => Promise<boolean>): Promise<TavilySource[]> {
  const options = {
    maxResults: RESULTS_PER_SEARCH,
    timeRange: request.timeRange,
    includeDomains: request.includeDomains,
  };
  const toSource = (
    result: { title: string; url: string; content?: string; publishedDate?: string | null },
    provider: "tavily" | "exa"
  ): TavilySource => ({
    title: result.title,
    url: result.url,
    domain: extractDomain(result.url),
    snippet: (result.content ?? "").slice(0, SNIPPET_MAX_CHARS),
    excerpt: (result.content ?? "").slice(0, AI_EXCERPT_MAX_CHARS),
    imageUrl: null,
    publishedAt: knownPublicationTime(result.publishedDate ?? null),
    type: request.typeHint,
    provider,
  });

  if (pool?.canSearch()) {
    const response = await pool.search(await request.query(), options);
    // 이미 처리됐을 수 있는 요청은 다른 공급자에게 반복하지 않는다.
    if (response.status === "unknown_delivery") return [];
    // 정상으로 돌아온 "결과 없음"은 다시 찾지 않는다. 다른 곳에 또 물어봐도 요금만 든다.
    if (response.status === "ok") return response.results.map((result) => toSource(result, "tavily"));
  }

  if (!isExaEnabled()) return [];
  const month = new Date().toISOString().slice(0, 7);
  if (!allowExa || !reserve || !(await reserve()) || new Date().toISOString().slice(0, 7) !== month) {
    recordDiagnostic("search_exa", "skipped", { skippedCount: 1 });
    return [];
  }
  const query = await request.query();
  // 검색어를 만드는 동안 UTC 월이 바뀌면 지난달 예약을 이번 달에 쓰지 않는다.
  if (new Date().toISOString().slice(0, 7) !== month) {
    recordDiagnostic("search_exa", "skipped", { skippedCount: 1 });
    return [];
  }
  const exaResults = await exaSearch(query, options);
  recordDiagnostic("search_fallback", "fallback", { outputCount: exaResults.length });
  return exaResults.map((result) => toSource(result, "exa"));
}

function normalizeUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    const trackingParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "fbclid",
      "gclid",
    ];
    for (const key of trackingParams) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.trim().toLowerCase();
  }
}

function dedupeByUrl(sources: TavilySource[]): TavilySource[] {
  const seen = new Set<string>();
  const deduped: TavilySource[] = [];
  for (const source of sources) {
    const key = normalizeUrlKey(source.url);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(source);
  }
  return deduped;
}

// ─── Main export (news/social/data 수집 + 재분류) ──────────────────────────────

/**
 * 키워드를 따옴표로 감싸 exact match를 강화합니다.
 * 이미 따옴표가 있거나 단일 단어인 경우 그대로 사용합니다.
 */
function exactMatchKeyword(keyword: string): string {
  const trimmed = keyword.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  if (!trimmed.includes(" ")) return trimmed;
  return `"${trimmed}"`;
}

export interface CollectSourcesOptions {
  /** 이 키워드에 쓸 유료 검색. 한 가지에 1회씩, 많아야 2회다. */
  readonly plan?: SearchPlan;
  /** 이번 달 Tavily 한도가 남아 있는지. 없으면 바로 대체 검색을 쓴다. */
  readonly pool?: TavilyPool;
  readonly reserveExa?: () => Promise<boolean>;
  /** Tavily가 중간에 실패한 때도 회차에서 이 소식에 배정한 범위만 대체 검색한다. */
  readonly exaPlan?: SearchPlan;
}

export async function collectSources(
  keyword: string,
  eventContext?: EventContext,
  { plan: searchPlan = FULL_SEARCH, pool, reserveExa, exaPlan = searchPlan }: CollectSourcesOptions = {}
): Promise<Record<SourceType, TavilySource[]>> {
  const exact = exactMatchKeyword(keyword);
  // 확인된 Tavily 키 또는 승인된 Exa 예약이 있을 때만 생성한다.
  // 일반·커뮤니티·대체 검색이 동시에 필요해도 한 주제의 계획은 하나다.
  let planning: ReturnType<typeof buildSearchQueryPlanViaLlm> | undefined;
  const query = async () => {
    if (!eventContext) return exact;
    planning ??= buildSearchQueryPlanViaLlm(keyword, eventContext.articles);
    const plan = await planning;
    return plan?.disambiguationTerms.length
      ? `${exact} ${plan.disambiguationTerms.join(" ")}`
      : exact;
  };

  const [naverSources, broad, community] = await Promise.all([
    collectNaverSources(keyword),
    searchPlan.broad
      ? fetchByQuery({ query, typeHint: "news", timeRange: "week" }, pool, exaPlan.broad, reserveExa)
      : Promise.resolve([]),
    searchPlan.community
      ? fetchByQuery(
          { query, typeHint: "social", timeRange: "month", includeDomains: COMMUNITY_AND_DATA_DOMAINS },
          pool,
          exaPlan.community,
          reserveExa
        )
      : Promise.resolve([]),
  ]);

  const merged = dedupeByUrl([
    ...naverSources.news,
    ...naverSources.social,
    ...naverSources.data,
    ...broad,
    ...community,
  ]);
  const relevant = filterRelevantSources(merged, keyword, eventContext?.aliases);
  recordDiagnostic("lexical_relevance", "ok", {
    inputCount: merged.length, outputCount: relevant.length, droppedCount: merged.length - relevant.length,
  });

  const originSources = eventContext ? toOriginSources(eventContext) : [];
  // plan이 있어도 event_summary가 비어 있으면 원본 기사 제목으로 폴백해 게이트가 항상 작동하게 한다.
  const eventSummary =
    (await planning)?.eventSummary ||
    (eventContext ? eventContext.articles.map((article) => article.title).slice(0, 3).join(" / ") : "");
  const gated = await filterByEventRelevance(keyword, eventSummary, relevant);

  // 한국 자료가 있으면 먼저 노출하되, 없으면 기존 글로벌 결과를 유지합니다.
  gated.sort((a, b) => scoreSourcePriority(b, keyword) - scoreSourcePriority(a, keyword));

  // origin 소스(원본 기사)는 어휘 필터·이벤트 게이트를 거치지 않고 최우선으로 배치됩니다.
  const ordered = dedupeByUrl([...originSources, ...gated]);
  recordDiagnostic("source_merge", "ok", { inputCount: originSources.length + gated.length, outputCount: ordered.length, duplicateUrls: originSources.length + gated.length - ordered.length, originCount: originSources.length });

  return groupByCategory(ordered);
}

/**
 * 이미 조사한 소식에 새 원본 기사를 더한다. 검색을 다시 하지 않으므로 요금이 없다.
 * 새 기사가 앞에 오고, 자리가 모자라면 오래된 자료부터 빠진다.
 */
export function mergeOriginSources(
  eventContext: EventContext,
  stored: readonly TavilySource[]
): Record<SourceType, TavilySource[]> {
  return groupByCategory(dedupeByUrl([...toOriginSources(eventContext), ...stored]));
}

function groupByCategory(sources: readonly TavilySource[]): Record<SourceType, TavilySource[]> {
  const limits: Record<SourceType, number> = {
    news: TAVILY_NEWS_RESULTS,
    social: TAVILY_SOCIAL_RESULTS,
    data: TAVILY_DATA_RESULTS,
  };
  const buckets: Record<SourceType, TavilySource[]> = {
    news: [],
    social: [],
    data: [],
  };

  for (const source of sources) {
    const category = classifySourceCategory(source);
    if (buckets[category].length >= limits[category]) continue;
    buckets[category].push({
      ...source,
      type: category,
    });
  }

  return buckets;
}
