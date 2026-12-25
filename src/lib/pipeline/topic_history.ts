import type { Keyword } from "@/lib/db/queries";
import { parseTopicIdentity } from "./topic_identity";

type NamedRank = Pick<Keyword, "keyword" | "rank">;

/** 지난 회차 순위. 이름표가 아니라 이름으로 잇는다. 이름표가 바뀌어도 "New"가 잘못 붙지 않는다. */
export function indexRanksByTopic(previous: readonly NamedRank[]): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const { keyword, rank } of previous) {
    const { key } = parseTopicIdentity(keyword);
    ranks.set(key, Math.min(ranks.get(key) ?? rank, rank));
  }
  return ranks;
}

export interface SeriesHistory {
  /** 최근 회차 중 이 제품 계열이 상위에 든 횟수. */
  readonly appearances: number;
  /** 바로 앞 회차의 순위. */
  readonly previousRank: number | null;
}

/**
 * 오래 떠 있는 소식을 세는 기준은 제품 계열이다. "Codex CLI 0.163"과 "Codex CLI 0.157"은
 * 서로 다른 소식이지만, 번호만 바뀌며 매일 올라오는 도구가 매번 처음인 척하면 안 된다.
 *
 * @param recentLists 최근 회차의 상위 목록. 가장 최근 회차가 맨 앞이다.
 */
export function buildSeriesHistory(
  recentLists: ReadonlyArray<readonly NamedRank[]>
): (keyword: string) => SeriesHistory {
  const ranksBySeries = recentLists.map((list) => {
    const ranks = new Map<string, number>();
    for (const { keyword, rank } of list) {
      const { seriesKey } = parseTopicIdentity(keyword);
      ranks.set(seriesKey, Math.min(ranks.get(seriesKey) ?? rank, rank));
    }
    return ranks;
  });
  return (keyword) => {
    const { seriesKey } = parseTopicIdentity(keyword);
    return {
      appearances: ranksBySeries.filter((ranks) => ranks.has(seriesKey)).length,
      previousRank: ranksBySeries[0]?.get(seriesKey) ?? null,
    };
  };
}
