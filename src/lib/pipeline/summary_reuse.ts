import type { Keyword } from "@/lib/db/queries";
import { parseTopicIdentity } from "./topic_identity";
import { reviewedCopyForReuse } from "./reuse_corrections";

const HOUR_MS = 60 * 60 * 1000;
/** 이보다 오래전에 마지막으로 나온 소식은 새로 조사한다. */
const REUSE_WINDOW_HOURS = 7 * 24;
const STALE_AFTER_HOURS = 24;
/** 한 회차에 다시 쓰는 요약 수. AI 사용료의 상한이기도 하다. */
export const MAX_REFRESHES_PER_RUN = 3;

export interface ReusableTopic {
  readonly keyword: Keyword;
  /** 지금 보이는 요약이 실제로 쓰인 시각. 재사용할 때마다 복사되므로 저장 시각과 다르다. */
  readonly writtenAt: Date;
}

/**
 * 최근 회차에서 요약이 있는 소식을 이름으로 찾을 수 있게 정리한다. 이름표가 같아도 이름이 다른
 * 소식이면 쓰지 않는다. 다른 제품의 설명이 붙는 일을 막기 위해서다.
 */
export function indexReusableTopics(
  rows: readonly Keyword[],
  now: Date
): Map<string, ReusableTopic> {
  const topics = new Map<string, ReusableTopic>();
  const newestFirst = rows
    .filter((row) => row.summary_short.trim() !== "")
    // 보정 전후 사본을 같은 글로 비교해 실제 작성 시각과 갱신 예산을 보존한다.
    .map((row) => ({ row: reviewedCopyForReuse(row), savedAt: new Date(row.created_at) }))
    .sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime());

  for (const { row, savedAt } of newestFirst) {
    const { key } = parseTopicIdentity(row.keyword);
    const known = topics.get(key);
    if (!known) {
      if (now.getTime() - savedAt.getTime() > REUSE_WINDOW_HOURS * HOUR_MS) continue;
      topics.set(key, { keyword: row, writtenAt: savedAt });
    } else if (row.summary_short === known.keyword.summary_short && savedAt < known.writtenAt) {
      topics.set(key, { ...known, writtenAt: savedAt });
    }
  }
  return topics;
}

/** AI가 요약을 쓰지 못해 제목으로 채워 둔 글. 다음 회차에 바로 다시 쓴다. */
export function isPlaceholderSummary(
  keyword: Pick<Keyword, "summary_short" | "top_source_title_ko" | "top_source_title">
): boolean {
  const summary = keyword.summary_short.trim();
  return (
    summary === keyword.top_source_title_ko?.trim() ||
    summary === keyword.top_source_title?.trim() ||
    summary.endsWith("관련 AI 트렌드가 최근 주목받고 있습니다.")
  );
}

export interface RefreshCandidate {
  readonly keywordId: string;
  readonly writtenAt: Date;
  readonly isPlaceholder: boolean;
  /** 저장된 요약을 쓸 때 근거로 삼은 원본 기사 주소. */
  readonly storedOriginUrls: readonly string[];
  readonly articles: ReadonlyArray<{ readonly url: string; readonly publishedAt: string | null }>;
}

/**
 * 새 기사가 없으면 다시 쓰지 않는다. 같은 자료로 다시 쓰면 돈만 들고 내용은 그대로다.
 * 새 기사가 있을 때는, 쓴 지 하루가 지났거나 근거 기사가 하나도 안 겹치면 다시 쓴다.
 */
export function needsRefresh(candidate: RefreshCandidate, now: Date): boolean {
  if (candidate.isPlaceholder) return candidate.articles.length > 0;
  const stored = new Set(candidate.storedOriginUrls);
  const hasNewerArticle = candidate.articles.some(
    ({ url, publishedAt }) =>
      !stored.has(url) && publishedAt !== null && new Date(publishedAt) > candidate.writtenAt
  );
  if (!hasNewerArticle) return false;
  const isStale = now.getTime() - candidate.writtenAt.getTime() >= STALE_AFTER_HOURS * HOUR_MS;
  const isUnrelated = !candidate.articles.some(({ url }) => stored.has(url));
  return isStale || isUnrelated;
}

/** @param candidates 순위 순서. 앞에 있는 소식부터 다시 쓴다. */
export function selectRefreshes(candidates: readonly RefreshCandidate[], now: Date): Set<string> {
  return new Set(
    candidates
      .filter((candidate) => needsRefresh(candidate, now))
      .slice(0, MAX_REFRESHES_PER_RUN)
      .map(({ keywordId }) => keywordId)
  );
}
