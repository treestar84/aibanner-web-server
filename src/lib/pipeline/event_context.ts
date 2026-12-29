import type { NormalizedKeyword } from "./keywords";
import type { RssItem } from "./rss";
import { classifySourceCategory } from "./source_category";
import { AI_EXCERPT_MAX_CHARS, SNIPPET_MAX_CHARS } from "./snippet_policy";
import type { TavilySource } from "./tavily";
import { isAllowedEvidence, isKeywordBoostOnly } from "./keyword_boost_policy";

const MAX_EVENT_CONTEXT_ARTICLES = 5;

export interface EventContextArticle {
  readonly title: string;
  readonly url: string;
  readonly domain: string;
  readonly snippet: string;
  /** 요약을 쓸 때만 보는 긴 발췌. 화면에 내보내거나 저장하지 않는다. */
  readonly excerpt: string;
  readonly publishedAt: string | null;
  readonly tier: string;
}

export interface EventContext {
  readonly keyword: string;
  /** 같은 소식을 가리키는 다른 표기. 검색 결과를 고를 때 쓴다. */
  readonly aliases: readonly string[];
  readonly articles: readonly EventContextArticle[];
}

function tierOrder(tier: string): number {
  switch (tier) {
    case "P0_CURATED":
      return 0;
    case "P1_CONTEXT":
      return 1;
    case "P2_RAW":
      return 2;
    case "COMMUNITY":
      return 3;
    default:
      return 9;
  }
}

export function normalizeUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.trim().toLowerCase();
  }
}

export function buildEventContext(
  keyword: NormalizedKeyword,
  items: readonly RssItem[]
): EventContext {
  const matched = [...keyword.candidates.matchedItems]
    .map((index) => items[index])
    .filter((item): item is RssItem => item != null && !isKeywordBoostOnly(item))
    .sort((a, b) => tierOrder(a.tier) - tierOrder(b.tier));

  const seen = new Set<string>();
  const articles: EventContextArticle[] = [];
  for (const item of matched) {
    const key = normalizeUrlKey(item.link);
    if (seen.has(key)) continue;
    seen.add(key);
    articles.push({
      title: item.title,
      url: item.link,
      domain: item.sourceDomain,
      snippet: (item.summary ?? "").slice(0, SNIPPET_MAX_CHARS),
      excerpt: (item.summary ?? "").slice(0, AI_EXCERPT_MAX_CHARS),
      publishedAt: item.publishedAt ? item.publishedAt.toISOString() : null,
      tier: item.tier,
    });
    if (articles.length >= MAX_EVENT_CONTEXT_ARTICLES) break;
  }

  return { keyword: keyword.keyword, aliases: keyword.aliases, articles };
}

export function toOriginSources(context: EventContext): TavilySource[] {
  return context.articles.filter(isAllowedEvidence).map((article) => {
    const base = {
      title: article.title,
      url: article.url,
      domain: article.domain,
      snippet: article.snippet,
      publishedAt: article.publishedAt,
    };
    return {
      ...base,
      excerpt: article.excerpt,
      imageUrl: null,
      type: classifySourceCategory(base),
      provider: "origin" as const,
    };
  });
}

/** 분류별 한도로 제외한 기사는 요약이나 본문 수집의 근거로도 사용하지 않는다. */
export function publishedOriginArticles(
  context: EventContext,
  sources: readonly Pick<TavilySource, "url" | "provider">[],
): EventContextArticle[] {
  const retained = new Set(sources.filter((s) => s.provider === "origin").map((s) => s.url));
  return context.articles.filter((article) => retained.has(article.url));
}
