import { knownPublicationTime } from "./source_publication_time";
import type { TavilySource } from "@/lib/pipeline/tavily";
import { classifySourceCategory } from "@/lib/pipeline/source_category";
import { isAllowedEvidence } from "./keyword_boost_policy";
import { buildEvidenceNames, classifyEvidence, prepareArticle } from "./evidence_match";
import {
  evaluateSourceQuality,
  SOURCE_RELEVANCE_THRESHOLD,
} from "@/lib/pipeline/source_quality";

const KOREAN_SOURCE_DOMAINS = new Set([
  "naver.com",
  "blog.naver.com",
  "cafe.naver.com",
  "news.naver.com",
  "aitimes.com",
  "etnews.com",
  "zdnet.co.kr",
  "bloter.net",
  "it.chosun.com",
  "ddaily.co.kr",
  "hankyung.com",
  "mk.co.kr",
  "chosun.com",
  "joongang.co.kr",
  "yna.co.kr",
  "news.hada.io",
  "clien.net",
  "velog.io",
  "tistory.com",
  "brunch.co.kr",
]);

/**
 * @param aliases 순위에 오른 키워드의 다른 표기. 넘기면 제목이나 요약에 그 이름이 있는 글만 남긴다.
 *   사용자가 직접 친 검색어는 이름이 아닐 수 있으므로 넘기지 않는다.
 */
export function filterRelevantSources(
  sources: readonly TavilySource[],
  keyword: string,
  aliases?: readonly string[]
): TavilySource[] {
  sources = sources.filter(isAllowedEvidence);
  if (aliases) {
    const names = buildEvidenceNames(keyword, aliases);
    return sources.filter(
      (source) =>
        classifyEvidence(names, prepareArticle({ title: source.title, summary: source.snippet })) !== "none"
    );
  }
  if (tokenize(keyword).length <= 1) {
    return [...sources];
  }

  return sources.filter((source) =>
    evaluateSourceQuality({
      keyword,
      title: source.title,
      snippet: source.snippet,
      url: source.url,
      domain: source.domain,
      provider: source.provider,
      category: source.type,
    }).passesThreshold
  );
}

const OTHER_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}]/u;
const RECENT_SOURCE_WINDOW_MS = 72 * 60 * 60 * 1000;

export function scoreSourcePriority(source: TavilySource, keyword: string): number {
  const quality = evaluateSourceQuality({
    keyword,
    title: source.title,
    snippet: source.snippet,
    url: source.url,
    domain: source.domain,
    provider: source.provider,
    category: source.type,
  });
  let priorityScore = quality.relevanceScore;

  if (quality.relevanceScore >= SOURCE_RELEVANCE_THRESHOLD && isKoreanPreferredSource(source)) {
    const isSocial = classifySourceCategory(source) === "social";
    priorityScore += isSocial ? 0.6 : 1.2;
  }
  if (quality.relevanceScore >= SOURCE_RELEVANCE_THRESHOLD && source.provider === "naver") {
    priorityScore += 0.2;
  }
  if (source.provider === "origin") {
    priorityScore += 2.0;
  }
  if (isWithinRecentWindow(source.publishedAt)) {
    priorityScore += 0.3;
  }
  // 한 번에 20건씩 받으면 읽을 수 없는 언어의 글이 섞여 온다. 한국어·영문 글을 먼저 보여 준다.
  if (OTHER_SCRIPT_RE.test(source.title) && !hasKoreanText(source.title)) {
    priorityScore -= 0.8;
  }

  return priorityScore;
}

function isWithinRecentWindow(publishedAt: string | null | undefined): boolean {
  const now = Date.now();
  const time = knownPublicationTime(publishedAt ?? null, now);
  return time !== null && now - Date.parse(time) <= RECENT_SOURCE_WINDOW_MS;
}

export function isKoreanPreferredSource(
  source: Pick<TavilySource, "domain" | "title" | "snippet" | "provider">
): boolean {
  if (source.provider === "naver") {
    return true;
  }

  const domain = normalizeDomain(source.domain);
  if (domain.endsWith(".kr")) {
    return true;
  }
  for (const knownDomain of KOREAN_SOURCE_DOMAINS) {
    if (domain === knownDomain || domain.endsWith(`.${knownDomain}`)) {
      return true;
    }
  }

  return hasKoreanText(source.title) || hasKoreanText(source.snippet);
}

function tokenize(value: string): readonly string[] {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[_\-·/@:]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2 && token !== "ai");
}

function normalizeDomain(domain: string | null | undefined): string {
  return (domain ?? "").trim().toLowerCase().replace(/^www\./, "");
}

function hasKoreanText(value: string | null | undefined): boolean {
  return /[가-힣]/.test(value ?? "");
}
