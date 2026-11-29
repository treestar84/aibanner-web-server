// 네이버 데이터랩 검색어트렌드 API 클라이언트.
//
// 옆 모듈 naver_search.ts와 이름은 비슷하지만 완전히 다른 물건이다:
// naver_search.ts는 /v1/search/*(콘텐츠 수집), 이 모듈은 /v1/datalab/search
// (검색 관심도 지수). 엔드포인트·요청 형식(GET vs POST JSON)·응답 형태·쿼터
// (25,000/일 vs 1,000/일)가 전부 달라 별도 모듈로 분리했다.
//
// 반환하는 값은 절대 검색 횟수가 아니라 요청 구간 내 최고점 기준 0~100 상대
// 지수를 0~1로 스케일한 것이다. 랭킹에는 소폭 보정치로만 쓰고(ranking_policy
// 의 calculateSearchInterestDelta), 발굴 단계에는 절대 개입하지 않는다.

const DATALAB_ENDPOINT = "https://openapi.naver.com/v1/datalab/search";

// 요청 1회에 담을 수 있는 keywordGroups 상한(공식 문서). 그룹당 키워드 1개로
// 쓰므로 "요청 1회 = 키워드 5개 조회"가 된다.
export const DATALAB_KEYWORDS_PER_REQUEST = 5;

const DATALAB_TIMEOUT_MS = 6_000;
const DATALAB_MAX_CANDIDATES = 20;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface KeywordSearchInterestRow {
  keywordText: string;
  /** YYYY-MM-DD (KST 기준, 네이버 응답의 period를 그대로 사용) */
  interestDate: string;
  /** 네이버 응답 원본 0~100 상대 지수 */
  ratio: number;
}

export interface DatalabConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  historyDays: number;
  /** 크론 1회당 관심도를 조회할 상위 후보 개수 */
  candidateLimit: number;
}

export type DatalabFetch = (
  url: string,
  init: RequestInit & { headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export interface DatalabDeps {
  config: DatalabConfig;
  now: () => Date;
  fetchImpl: DatalabFetch;
  loadCachedRatios: (
    keywords: string[],
    fetchedSince: Date,
    signal: AbortSignal
  ) => Promise<Map<string, number>>;
  saveRatios: (rows: KeywordSearchInterestRow[], signal: AbortSignal) => Promise<void>;
}

interface DatalabPoint {
  period?: string;
  ratio?: number;
}

interface DatalabResponse {
  results?: {
    title?: string;
    data?: DatalabPoint[];
  }[];
}

function parseBooleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (value == null) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

function parsePositiveIntEnv(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

export function resolveDatalabConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): DatalabConfig {
  return {
    enabled: parseBooleanEnv(env.NAVER_DATALAB_ENABLED, false),
    // 데이터랩은 검색 API와 같은 네이버 개발자 앱 credentials를 그대로 쓴다.
    clientId: env.NAVER_CLIENT_ID ?? "",
    clientSecret: env.NAVER_CLIENT_SECRET ?? "",
    historyDays: parsePositiveIntEnv(env.NAVER_DATALAB_HISTORY_DAYS, 30, 1, 365),
    candidateLimit: parsePositiveIntEnv(
      env.NAVER_DATALAB_CANDIDATE_LIMIT,
      20,
      0,
      DATALAB_MAX_CANDIDATES
    ),
  };
}

/**
 * 주어진 시각이 속한 KST 날짜의 자정(UTC 인스턴스)을 돌려준다.
 * "오늘 이미 조회했는가"의 기준선이며, 서버 로컬 타임존과 무관하게 동작한다.
 */
export function startOfKstDay(now: Date): Date {
  const kstMs = now.getTime() + KST_OFFSET_MS;
  const kstMidnight = Math.floor(kstMs / 86_400_000) * 86_400_000;
  return new Date(kstMidnight - KST_OFFSET_MS);
}

function formatKstDate(instant: Date): string {
  return new Date(instant.getTime() + KST_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function defaultLoadCachedRatios(
  keywords: string[],
  fetchedSince: Date,
  signal: AbortSignal
): Promise<Map<string, number>> {
  // DB 모듈은 import 시점에 DATABASE_URL을 요구하므로 동적 import로 미룬다.
  const { getKeywordSearchInterestFetchedSince } = await import(
    "@/lib/db/keyword-search-interest"
  );
  return getKeywordSearchInterestFetchedSince(keywords, fetchedSince, signal);
}

async function defaultSaveRatios(
  rows: KeywordSearchInterestRow[],
  signal: AbortSignal
): Promise<void> {
  const { upsertKeywordSearchInterest } = await import("@/lib/db/keyword-search-interest");
  await upsertKeywordSearchInterest(rows, signal);
}

const defaultFetchImpl: DatalabFetch = (url, init) => fetch(url, init);

function resolveDeps(overrides: Partial<DatalabDeps>): DatalabDeps {
  return {
    config: overrides.config ?? resolveDatalabConfig(),
    now: overrides.now ?? (() => new Date()),
    fetchImpl: overrides.fetchImpl ?? defaultFetchImpl,
    loadCachedRatios: overrides.loadCachedRatios ?? defaultLoadCachedRatios,
    saveRatios: overrides.saveRatios ?? defaultSaveRatios,
  };
}

function validatedPoints(
  points: DatalabPoint[],
  startDate: string,
  endDate: string,
): Map<string, number> {
  const valid = new Map<string, number>();
  for (const { period, ratio } of points) {
    if (typeof period !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(period) ||
        period < startDate || period > endDate ||
        typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 || ratio > 100) {
      continue;
    }
    const date = new Date(`${period}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(period)) continue;
    valid.set(period, ratio);
  }
  return valid;
}

/**
 * 상위 후보 키워드들의 검색 관심도(0~1)를 돌려준다.
 * 오늘 이미 조회한 키워드는 DB 캐시에서 재사용하고, 나머지만 API로 채운다.
 * 어떤 실패도 throw하지 않으며, 값을 못 구한 키워드는 맵에서 생략된다
 * (호출부는 이를 "감점"이 아니라 "신호 없음"으로 다뤄야 한다).
 */
export async function getSearchInterest(
  candidateKeywords: string[],
  overrides: Partial<DatalabDeps> = {}
): Promise<Map<string, number>> {
  const result = new Map<string, number>();

  const deps = resolveDeps(overrides);
  const { config } = deps;
  if (!config.enabled || !config.clientId || !config.clientSecret) {
    return result;
  }
  const keywords = [...new Set(candidateKeywords.map((keyword) => keyword.trim()))]
    .filter(Boolean)
    .slice(0, Math.min(config.candidateLimit, DATALAB_MAX_CANDIDATES));
  if (keywords.length === 0) return result;

  const signal = AbortSignal.timeout(DATALAB_TIMEOUT_MS);
  const now = deps.now();
  const todayStartKst = startOfKstDay(now);

  let cached: Map<string, number>;
  try {
    cached = await deps.loadCachedRatios(keywords, todayStartKst, signal);
  } catch {
    console.warn("[naver_datalab] cache unavailable; skipping lookup");
    return result;
  }

  const missing: string[] = [];
  for (const keyword of keywords) {
    const ratio = cached.get(keyword);
    if (ratio == null || !Number.isFinite(ratio) || ratio < 0 || ratio > 100) {
      missing.push(keyword);
      continue;
    }
    if (ratio > 0) result.set(keyword, parseFloat((ratio / 100).toFixed(4)));
  }
  if (missing.length === 0) return result;

  const endDate = formatKstDate(now);
  const startDate = formatKstDate(
    new Date(todayStartKst.getTime() - config.historyDays * 86_400_000)
  );

  // 청크를 순차로 돌린다: 쿼터(1,000/일)가 병목은 아니지만 크론 4회/일이
  // 동시에 몰릴 이유도 없고, 한 청크 실패가 다른 청크를 막지 않게 하면 충분.
  for (const group of chunk(missing, DATALAB_KEYWORDS_PER_REQUEST)) {
    if (signal.aborted) break;
    try {
      const res = await deps.fetchImpl(DATALAB_ENDPOINT, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "X-Naver-Client-Id": config.clientId,
          "X-Naver-Client-Secret": config.clientSecret,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startDate,
          endDate,
          timeUnit: "date",
          keywordGroups: group.map((keyword) => ({
            groupName: keyword,
            keywords: [keyword],
          })),
        }),
      });
      if (!res.ok) continue;

      const data = (await res.json()) as DatalabResponse;
      const rows: KeywordSearchInterestRow[] = [];

      const unprocessed = new Set(group);
      for (const entry of data.results ?? []) {
        const keywordText = entry.title;
        if (!keywordText || !unprocessed.delete(keywordText)) continue;
        const points = validatedPoints(entry.data ?? [], startDate, endDate);
        let latestDate = "";
        let latestRatio = 0;
        for (const [interestDate, ratio] of points) {
          rows.push({ keywordText, interestDate, ratio });
          if (ratio > 0 && interestDate > latestDate) {
            latestDate = interestDate;
            latestRatio = ratio;
          }
        }
        if (latestDate) result.set(keywordText, parseFloat((latestRatio / 100).toFixed(4)));
      }

      if (rows.length > 0) {
        try {
          await deps.saveRatios(rows, signal);
        } catch {
          console.warn("[naver_datalab] interest upsert failed");
        }
      }
    } catch {
      console.warn("[naver_datalab] datalab request failed");
    }
  }

  return result;
}
