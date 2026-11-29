import { sql } from "./client";

export interface KeywordSearchInterestRecord {
  keywordText: string;
  interestDate: string;
  ratio: number;
}

/**
 * 오늘(KST) 이미 데이터랩에서 받아온 키워드의 관심도 지수를 돌려준다.
 * 크론이 하루 4회 독립 프로세스로 도는 구조라 인메모리 캐시로는 같은 날
 * 같은 키워드의 중복 호출을 막을 수 없어, 이 테이블이 캐시 역할을 겸한다.
 */
export async function getKeywordSearchInterestFetchedSince(
  keywords: string[],
  fetchedSince: Date,
  signal: AbortSignal,
  oldestInterestDate: string,
): Promise<Map<string, number>> {
  if (keywords.length === 0) return new Map();

  const [rows] = (await sql.transaction([sql`
    SELECT DISTINCT ON (keyword_text) keyword_text,
      CASE WHEN interest_date >= ${oldestInterestDate}::date THEN ratio ELSE 0 END AS ratio
    FROM keyword_search_interest
    WHERE keyword_text = ANY(${keywords})
      AND fetched_at >= ${fetchedSince.toISOString()}
    ORDER BY keyword_text, (ratio > 0 AND interest_date >= ${oldestInterestDate}::date) DESC, interest_date DESC
  `], { readOnly: true, fetchOptions: { signal } })) as { keyword_text: string; ratio: string | number }[][];

  const map = new Map<string, number>();
  for (const row of rows) {
    const ratio = typeof row.ratio === "number" ? row.ratio : Number(row.ratio);
    if (!Number.isFinite(ratio)) continue;
    map.set(row.keyword_text, ratio);
  }
  return map;
}

/**
 * 데이터랩 응답의 날짜 구간 전체를 한 번에 upsert한다.
 * 요청 1회 = 쿼터 1 소진이고 구간 길이는 소진량과 무관하므로, 받은 날짜를
 * 전부 저장해두면 추가 비용 없이 시계열 이력이 쌓인다.
 */
export async function upsertKeywordSearchInterest(
  rows: KeywordSearchInterestRecord[],
  signal: AbortSignal,
): Promise<void> {
  if (rows.length === 0) return;

  await sql.transaction([sql`
    INSERT INTO keyword_search_interest (keyword_text, interest_date, ratio, fetched_at)
    SELECT t.keyword_text, t.interest_date, t.ratio, now()
    FROM UNNEST(
      ${rows.map((row) => row.keywordText)}::text[],
      ${rows.map((row) => row.interestDate)}::date[],
      ${rows.map((row) => row.ratio)}::numeric[]
    ) AS t(keyword_text, interest_date, ratio)
    ON CONFLICT (keyword_text, interest_date) DO UPDATE
    SET ratio = EXCLUDED.ratio,
        fetched_at = now()
  `], { fetchOptions: { signal } });
}
