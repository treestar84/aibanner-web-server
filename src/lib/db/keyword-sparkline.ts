export interface KeywordDailyCount {
  keyword_id: string;
  stat_date: string;
  appearance_count: number;
}

interface SparklineRange {
  keywordIds: string[];
  startInclusive: string;
  endExclusive: string;
}

type ReadDailyCounts = (range: SparklineRange) => Promise<KeywordDailyCount[]>;

/**
 * 7개의 최근 기록이 아니라 오늘을 포함한 연속된 UTC 날짜별 등장 횟수다.
 * 조회 함수 주입으로 운영 DB 없이 날짜 경계·빈 날짜·배치 호출을 검증한다.
 */
export async function loadKeywordSparklines(
  keywordIds: readonly string[],
  readDailyCounts: ReadDailyCounts,
  days = 7,
  now = new Date(),
): Promise<Map<string, number[]>> {
  const ids = [...new Set(keywordIds.filter((id) => id.length > 0))];
  if (!ids.length) return new Map();

  const count = Number.isFinite(days)
    ? Math.max(1, Math.min(30, Math.trunc(days)))
    : 7;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayMs = 86_400_000;
  const start = today - (count - 1) * dayMs;
  const dates = Array.from({ length: count }, (_, i) =>
    new Date(start + i * dayMs).toISOString().slice(0, 10),
  );
  const rows = await readDailyCounts({
    keywordIds: ids,
    startInclusive: new Date(start).toISOString(),
    endExclusive: new Date(today + dayMs).toISOString(),
  });
  const allowedIds = new Set(ids);
  const allowedDates = new Set(dates);
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!allowedIds.has(row.keyword_id) || !allowedDates.has(row.stat_date)) {
      continue;
    }
    const daily = counts.get(row.keyword_id) ?? new Map<string, number>();
    daily.set(row.stat_date, row.appearance_count);
    counts.set(row.keyword_id, daily);
  }
  return new Map(
    ids.map((id) => {
      const daily = counts.get(id);
      return [id, daily ? dates.map((date) => daily.get(date) ?? 0) : []];
    }),
  );
}
