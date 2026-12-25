interface GroupableKeyword {
  readonly score: number;
  readonly group_key?: string | null;
}

export interface TrendGroup<T> {
  readonly groupKey: string;
  readonly items: T[];
}

/**
 * 순위 목록과 순위 밖 묶음을 나눈다. 묶음에는 점수로 보면 `limit` 안에
 * 들었을 소식만 담아, 목록에서 빠진 것이 무엇인지 그대로 보여준다.
 */
export function splitTrendGroups<T extends GroupableKeyword>(
  keywords: readonly T[],
  limit: number
): { ranked: T[]; groups: TrendGroup<T>[] } {
  const groups = new Map<string, T[]>();
  for (const keyword of keywords) {
    if (!keyword.group_key) continue;
    const ahead = keywords.filter((other) => other.score > keyword.score).length;
    if (ahead >= limit) continue;
    const items = groups.get(keyword.group_key) ?? [];
    items.push(keyword);
    groups.set(keyword.group_key, items);
  }
  return {
    ranked: keywords.filter((keyword) => !keyword.group_key),
    groups: [...groups].map(([groupKey, items]) => ({
      groupKey,
      items: items.sort((a, b) => b.score - a.score),
    })),
  };
}
