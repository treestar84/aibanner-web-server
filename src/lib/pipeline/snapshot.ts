import { isArticleLink } from "@/lib/article-link";
import { withModelUsage } from "./model_usage";
import { observe, reviewPublication } from "./publication_review";
import { matchedSubject, reviewStories } from "./story_review";
import { mapWithConcurrency } from "./concurrency";
import { collectRssItems } from "./rss";
import { collectHnItems } from "./hn_source";
import { collectGithubItems } from "./github_source";
import { collectYoutubeItems } from "./youtube_source";
import { collectGithubReleaseItems } from "./github_releases_source";
import { collectProductHuntTopItems } from "./product_hunt_top_source";
import { collectRedditItems } from "./reddit_source";
import { collectProviderChangelogItems } from "./provider_changelogs_source";
import {
  AllPartsFailed,
  canAdvanceWindow,
  sourceFailureCounts,
  describeError,
  formatProblems,
  SourceDisabledError,
  statusOf,
  validateCollectedItems,
  type CollectionActivity,
  type SourceReport,
  type SourceStatus,
} from "./source_report";
import { collectTechmemeItems } from "./techmeme_source";
import { collectOpenRouterItems } from "./openrouter_source";
import { collectHuggingFaceItems } from "./huggingface_source";
import { collectVendorAnnouncementItems } from "./vendor_announcements_source";
import { collectBlueskyItems } from "./bluesky_source";
import { collectKoraiaItems } from "./koraia_source";
import { withReviewedSpellings } from "./product_spelling";
import { isAllowedEvidence } from "./keyword_boost_policy";
import type { RssItem } from "./rss";
import { normalizeKeywords, type NormalizedKeyword } from "./keywords";
import { buildCanonicalIdIndex, resolveCanonicalKeywordIds } from "./keyword_identity";
import { compareTopicNames, parseTopicIdentity } from "./topic_identity";
import { buildSeriesHistory, indexRanksByTopic } from "./topic_history";
import {
  indexReusableTopics,
  isPlaceholderSummary,
  selectRefreshes,
  type ReusableTopic,
} from "./summary_reuse";
import {
  allocateSearches,
  calculateRunCredits,
  checkTavilyCredits,
  createExaReservation,
  EXA_SEARCHES_PER_RUN,
  NO_SEARCH,
  type SearchPlan,
} from "./search_budget";
import { rankKeywords } from "./scoring";
import type { ScoringProfile } from "./scoring";
import type { PipelineMode } from "./mode";
import { collectSources, mergeOriginSources, type TavilySource } from "./tavily";
import { buildEventContext, normalizeUrlKey, publishedOriginArticles, type EventContext } from "./event_context";
import { buildEvidenceNames, classifyEvidence, prepareArticle, sharesSpecificWord } from "./evidence_match";
import { isExaEnabled } from "./exa_source";
import { createTavilyPool, type TavilyPool } from "./tavily_client_pool";
import { pausedSearchKeys, pauseSearchKey, reserveExaSearch } from "@/lib/db/pipeline-guards";
import { withPipelineDiagnostics, withKeywordDiagnostics, setDiagnosticSnapshot, recordDiagnostic, observeSources, diagnosticFailure } from "./diagnostics";
import { batchTranslateTitles, classifyKeywordType, naturalizeKeywordKo } from "./summarize";
import { writeTopicSummary, type SummaryArticle } from "./topic_summary";
import type { KeywordLocaleAction } from "./summarize";
import { fetchTopSourceFullTexts } from "./jina_reader";
import { batchExtractArticleMetadata } from "./og-parser";
import { resolveSnapshotSource } from "./source_category";
import { missedPublicationSlots, publicationTimes, resolveScheduleUtc, type ScheduleSlot } from "./schedule";
import {
  applySearchInterestDeltas,
  buildKeywordPolicyMap,
  calculateKeywordPolicyDelta,
  calculateStabilityDelta,
  DEV_RELEASE_GROUP_KEY,
  separateDevReleases,
  suppressVersionFamilyDuplicates,
  type RankingHistoryStats,
} from "./ranking_policy";
import { getSearchInterest, resolveDatalabConfig } from "./naver_datalab";
import {
  applyInternalDelta,
  applyManualKeywordPriority,
  keywordLookupKeys,
  type RankedKeywordWithDelta,
} from "./manual_priority";
import {
  buildRankingCandidateDebug,
  calculateFixedCandidateBonus,
} from "./ranking_candidate_debug";
import {
  evaluateRankingQualityCandidate,
  parseRankingQualityFlags,
} from "./ranking_quality_policy";
import { buildRankingQualityCandidate } from "./snapshot_quality_adapter";
import { normalizeManualKeywordLookupKey } from "@/lib/manual-keywords";
import {
  persistSnapshot,
  type SnapshotEntry,
  type SourceCheckpoint,
  getRecentSnapshots,
  getTopKeywords,
  getSummarizedKeywords,
  getSourcesByKeyword,
  getSourceIngestionStates,
  getActiveManualKeywords,
  getRankingWeights,
  getRecentKeywordNames,
} from "@/lib/db/queries";
import type { Snapshot, Source, SourceIngestionState } from "@/lib/db/queries";
const RANKING_CANDIDATE_LIMIT = 20;
/** 이름표를 이어받을 때 돌아보는 기간. */
const KEYWORD_NAME_HISTORY_DAYS = 90;
const DEFAULT_DETAILED_KEYWORD_LIMIT = 10;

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

function parsePositiveFloatEnv(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseFloat(value ?? "");
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}


const DETAILED_KEYWORD_LIMIT = parsePositiveIntEnv(
  process.env.PIPELINE_DETAILED_KEYWORDS,
  DEFAULT_DETAILED_KEYWORD_LIMIT,
  1,
  RANKING_CANDIDATE_LIMIT
);
const KEYWORD_CONCURRENCY = parsePositiveIntEnv(
  process.env.PIPELINE_KEYWORD_CONCURRENCY,
  3,
  1,
  10
);
const LIGHTWEIGHT_CONCURRENCY = parsePositiveIntEnv(
  process.env.PIPELINE_LIGHTWEIGHT_CONCURRENCY,
  5,
  1,
  20
);
const MANUAL_KEYWORD_TOTAL_BONUS = parsePositiveFloatEnv(
  process.env.PIPELINE_MANUAL_KEYWORD_TOTAL_BONUS,
  6,
  0,
  100
);
const MANUAL_KEYWORD_INTERNAL_BONUS = parsePositiveFloatEnv(
  process.env.PIPELINE_MANUAL_KEYWORD_INTERNAL_BONUS,
  3,
  0,
  100
);

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface SourceWindowProfile {
  minHours: number;
  fallbackHours: number;
  maxHours: number;
  overlapMinutes: number;
}

interface PipelineRuntimeProfile {
  mode: PipelineMode;
  scoring: ScoringProfile;
  scheduleUtc: ScheduleSlot[];
  sourceWindow: SourceWindowProfile;
  allowExternalEnrichmentForNewKeywords: boolean;
  detailedKeywordLimit: number;
}

type SourcePlan = {
  key: string;
  perChannel?: false;
  collect: (windowHours: number) => Promise<RssItem[] | SourceReport>;
} | {
  key: "youtube";
  perChannel: true;
  collect: typeof collectYoutubeItems;
};

/** 같은 글이 여러 소스에 있으면 앞에 적힌 소스의 것을 쓴다. 공식·큐레이션 소스를 위에 둔다. */
const SOURCE_PLANS: SourcePlan[] = [
  { key: "product_hunt_top", collect: collectProductHuntTopItems },
  { key: "rss", collect: collectRssItems },
  { key: "vendor_announcements", collect: collectVendorAnnouncementItems },
  { key: "github_releases", collect: collectGithubReleaseItems },
  { key: "changelog", collect: collectProviderChangelogItems },
  { key: "openrouter", collect: collectOpenRouterItems },
  { key: "huggingface", collect: collectHuggingFaceItems },
  { key: "youtube", collect: collectYoutubeItems, perChannel: true },
  { key: "techmeme", collect: collectTechmemeItems },
  { key: "hn", collect: collectHnItems },
  { key: "github", collect: collectGithubItems },
  { key: "reddit", collect: collectRedditItems },
  { key: "bluesky", collect: collectBlueskyItems },
  { key: "koraia", collect: collectKoraiaItems },
];

function resolveSourceWindowProfile(): SourceWindowProfile {
  const legacyMin = process.env.PIPELINE_SOURCE_MIN_WINDOW_HOURS;
  const legacyFallback = process.env.PIPELINE_SOURCE_FALLBACK_WINDOW_HOURS;
  const legacyMax = process.env.PIPELINE_SOURCE_MAX_WINDOW_HOURS;
  const legacyOverlap = process.env.PIPELINE_SOURCE_OVERLAP_MINUTES;

  const minHours = parsePositiveIntEnv(
    process.env.PIPELINE_REALTIME_SOURCE_MIN_WINDOW_HOURS ?? legacyMin,
    24,
    1,
    168
  );
  const maxHours = parsePositiveIntEnv(
    process.env.PIPELINE_REALTIME_SOURCE_MAX_WINDOW_HOURS ?? legacyMax,
    96,
    6,
    720
  );
  const fallbackHours = parsePositiveIntEnv(
    process.env.PIPELINE_REALTIME_SOURCE_FALLBACK_WINDOW_HOURS ?? legacyFallback,
    24,
    1,
    720
  );
  const overlapMinutes = parsePositiveIntEnv(
    process.env.PIPELINE_REALTIME_SOURCE_OVERLAP_MINUTES ?? legacyOverlap,
    45,
    5,
    360
  );

  const normalizedMin = Math.min(minHours, maxHours);
  const normalizedMax = Math.max(minHours, maxHours);
  return {
    minHours: normalizedMin,
    fallbackHours: clampNumber(fallbackHours, normalizedMin, normalizedMax),
    maxHours: normalizedMax,
    overlapMinutes,
  };
}

const DEFAULT_SCORING_WEIGHTS = {
  recency: 0.28,
  frequency: 0.12,
  authority: 0.08,
  velocity: 0.30,
  engagement: 0.22,
  internal: 0,
};

async function resolveRuntimeProfile(mode: PipelineMode): Promise<PipelineRuntimeProfile> {
  const scheduleUtc = resolveScheduleUtc(mode);

  // DB에서 관리자 설정 가중치 조회, 실패 시 기본값 사용
  let weights = DEFAULT_SCORING_WEIGHTS;
  try {
    const dbWeights = await getRankingWeights();
    weights = {
      recency: dbWeights.w_recency,
      frequency: dbWeights.w_frequency,
      authority: dbWeights.w_authority,
      velocity: dbWeights.w_velocity,
      engagement: dbWeights.w_engagement ?? DEFAULT_SCORING_WEIGHTS.engagement,
      internal: dbWeights.w_internal,
    };
  } catch (err) {
    console.warn("[snapshot] ranking weights unavailable, using defaults", describeError(err));
  }

  const scoring: ScoringProfile = {
    recencyHalfLifeHours: parsePositiveFloatEnv(
      process.env.PIPELINE_REALTIME_RECENCY_HALFLIFE_HOURS,
      9,
      1,
      168
    ),
    velocityRecentWindowHours: parsePositiveFloatEnv(
      process.env.PIPELINE_REALTIME_VELOCITY_RECENT_HOURS,
      6,
      1,
      24
    ),
    velocityBaselineWindowHours: parsePositiveFloatEnv(
      process.env.PIPELINE_REALTIME_VELOCITY_BASELINE_HOURS,
      18,
      1,
      96
    ),
    weights,
  };

  const detailedKeywordLimit = parsePositiveIntEnv(
    process.env.PIPELINE_REALTIME_DETAILED_KEYWORDS,
    DETAILED_KEYWORD_LIMIT,
    1,
    RANKING_CANDIDATE_LIMIT
  );

  return {
    mode,
    scoring,
    scheduleUtc,
    sourceWindow: resolveSourceWindowProfile(),
    allowExternalEnrichmentForNewKeywords: true,
    detailedKeywordLimit,
  };
}

// ─── Snapshot ID ──────────────────────────────────────────────────────────────

function parseUtcMillis(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms)) return null;
  return ms;
}

function resolveIncrementalWindowHours(
  sourceWindow: SourceWindowProfile,
  state: SourceIngestionState | undefined,
  nowMs: number,
): number {
  if (!state?.last_success_at_utc) {
    return sourceWindow.fallbackHours;
  }

  const lastSuccessMs = parseUtcMillis(state.last_success_at_utc);
  if (lastSuccessMs === null || lastSuccessMs >= nowMs) {
    return sourceWindow.fallbackHours;
  }

  const overlapMs = sourceWindow.overlapMinutes * 60 * 1000;
  const elapsedMs = nowMs - lastSuccessMs + overlapMs;
  const dynamicWindowHours = Math.ceil(elapsedMs / (1000 * 60 * 60));

  return clampNumber(
    dynamicWindowHours,
    sourceWindow.minHours,
    sourceWindow.maxHours
  );
}

function pickLatestPublishedAt(items: RssItem[]): string | null {
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const publishedMs = item.publishedAt.getTime();
    if (Number.isFinite(publishedMs) && publishedMs > latestMs) {
      latestMs = publishedMs;
    }
  }

  if (!Number.isFinite(latestMs)) return null;
  return new Date(latestMs).toISOString();
}

interface SourceResult {
  readonly activity?: CollectionActivity;
  readonly key: string;
  readonly status: SourceStatus;
  readonly partCount?: number;
  readonly problemCount?: number;
  readonly failures?: Record<string, number>;
  readonly checkpoints?: readonly SourceCheckpoint[];
  readonly items: readonly RssItem[];
  /** 실패하거나 꺼진 까닭. 서버 로그에만 쓴다. */
  readonly detail: string;
}

async function collectWithIncrementalWindow(
  profile: PipelineRuntimeProfile,
  plan: SourcePlan,
  stateMap: Map<string, SourceIngestionState>
): Promise<SourceResult> {
  const diagnosticStarted = Date.now();
  const stateKey = `${profile.mode}:${plan.key}`;
  const windowHours = resolveIncrementalWindowHours(
    profile.sourceWindow,
    stateMap.get(stateKey),
    diagnosticStarted,
  );

  const exceeded = new Set<string>();
  const channelHours = (id: string) => {
    const previous = stateMap.get(`${stateKey}:${id}`);
    const last = parseUtcMillis(previous?.last_success_at_utc);
    if (last !== null && diagnosticStarted - last > profile.sourceWindow.maxHours * 3_600_000) exceeded.add(id);
    return previous ? resolveIncrementalWindowHours(profile.sourceWindow, previous, diagnosticStarted) : windowHours;
  };

  const activityFor = (activity?: CollectionActivity) => activity && plan.perChannel
    ? { ...activity, windowExceeded: exceeded.size } : activity;
  let measured: CollectionActivity | undefined;
  try {
    const collected = plan.perChannel
      ? await plan.collect(windowHours, channelHours)
      : await plan.collect(windowHours);
    if (!Array.isArray(collected)) measured = collected.activity;
    const report = validateCollectedItems(Array.isArray(collected)
      ? { items: collected, partCount: 1, problems: [] }
      : collected);

    const status = statusOf(report);
    // 다음 시작점은 준비만 한다. 순위 생성이나 저장이 실패하면 이번 구간을 다시 읽는다.
    const checkpoint = canAdvanceWindow(report) ? {
      source_key: stateKey,
      last_success_at_utc: new Date(diagnosticStarted).toISOString(),
      last_published_at_utc: pickLatestPublishedAt(report.items),
      last_item_count: report.items.length,
      last_window_hours: windowHours,
    } : undefined;
    recordDiagnostic(`ingestion_${plan.key}`, status, {
      outputCount: report.items.length,
      droppedCount: report.problems.length,
      durationMs: Date.now() - diagnosticStarted,
    });
    return {
      key: plan.key,
      status,
      activity: activityFor(measured),
      partCount: report.partCount,
      problemCount: report.problems.length,
      failures: sourceFailureCounts(report.problems.map(p => p.reason)),
      checkpoints: [
        ...(checkpoint ? [checkpoint] : []),
        ...(report.successfulChannels ?? []).map(channel => ({
          source_key: `${stateKey}:${channel.channelId}`,
          last_success_at_utc: new Date(diagnosticStarted).toISOString(),
          last_published_at_utc: channel.latest,
          last_item_count: channel.count,
          last_window_hours: plan.perChannel ? channelHours(channel.channelId) : windowHours,
        })),
      ],
      items: report.items,
      detail: report.problems.length
        ? `${report.problems.length}/${report.partCount} failed (${formatProblems(report.problems)})`
        : "",
    };
  } catch (err) {
    // 실패한 소스는 마지막 성공 시각을 그대로 둔다. 다음 회차가 그때부터 다시 모은다.
    const disabled = err instanceof SourceDisabledError;
    recordDiagnostic(`ingestion_${plan.key}`, disabled ? "disabled" : diagnosticFailure(err), {
      durationMs: Date.now() - diagnosticStarted,
    });
    const detail = describeError(err);
    const parts = err instanceof AllPartsFailed ? err.problems : undefined;
    return {
      key: plan.key, status: disabled ? "disabled" : "failed", items: [], detail,
      activity: activityFor(err instanceof AllPartsFailed ? err.activity : measured),
      partCount: parts?.length, problemCount: parts?.length,
      failures: disabled ? undefined : sourceFailureCounts(parts?.map(p => p.reason) ?? [detail]),
    };
  }
}

/** 소스마다 한 줄. 고장은 경고로 남겨 로그에서 바로 걸러 볼 수 있게 한다. */
function logSourceResults(results: readonly SourceResult[]): void {
  const count = (status: SourceStatus) => results.filter((result) => result.status === status).length;
  console.log(
    `[sources] ok=${count("ok")} empty=${count("empty")} partial=${count("partial")} ` +
      `failed=${count("failed")} disabled=${count("disabled")}`
  );
  for (const { key, status, items, detail } of results) {
    const line = `[sources] ${key} status=${status} items=${items.length}${detail ? ` ${detail}` : ""}`;
    if (status === "failed" || status === "partial") console.warn(line);
    else console.log(line);
  }
}

const KOREAN_TEXT_RE = /[\uAC00-\uD7AF\u3130-\u318F\u1100-\u11FF]/;

function hasKoreanText(text: string): boolean {
  return KOREAN_TEXT_RE.test(text);
}

async function ensureLocalizedKeyword(
  keyword: string,
  existingKo?: string | null,
  existingEn?: string | null,
  // 스냅샷 사이클 pre-pass에서 신규 키워드들을 배치 호출해 미리 계산해 둔 결과.
  // 존재하면 개별 gpt-4o-mini 호출을 건너뛰고 재사용한다. 미존재/미스 시 기존과
  // 동일하게 단건 호출로 폴백하므로 동작·결과는 이전과 항상 동일하다.
  prebatched?: Map<string, { ko: string; en: string }>
): Promise<{ ko: string; en: string }> {
  const fallback = keyword.trim() || keyword;
  let ko = (existingKo ?? "").trim();
  let en = (existingEn ?? "").trim();
  const fallbackHasKorean = hasKoreanText(fallback);
  const pre = prebatched?.get(keyword);

  if (fallbackHasKorean) {
    if (!ko) ko = fallback;
    const needEnTranslation = !en || en === fallback;
    if (needEnTranslation) {
      en = pre?.en ?? (await batchTranslateTitles([keyword], "en"))[0] ?? fallback;
    }
  } else {
    if (!en) en = fallback;
    const needKoTranslation = !ko || ko === fallback;
    if (needKoTranslation) {
      if (pre) {
        ko = pre.ko;
      } else {
        // keep: 영문 원문 유지, natural: 자연스러운 한국어 표기, translate: 번역
        const [kwType] = await classifyKeywordType([keyword]);
        if (kwType === "translate") {
          ko = (await batchTranslateTitles([keyword], "ko"))[0] ?? fallback;
        } else if (kwType === "natural") {
          ko = (await naturalizeKeywordKo([keyword]))[0] ?? fallback;
        } else {
          ko = fallback; // keep: 영문 그대로
        }
      }
    }
  }

  return {
    ko: ko || fallback,
    en: en || fallback,
  };
}

/**
 * 스냅샷 사이클 pre-pass: "신규(로컬라이즈 캐시 없음)" 키워드 목록을 모아
 * classifyKeywordType / batchTranslateTitles / naturalizeKeywordKo를 각각
 * 최대 1회씩(타입별 그룹 배치)만 호출해 ko/en 쌍을 미리 계산한다.
 * ensureLocalizedKeyword와 동일한 분기 로직을 배치 형태로 재현하므로
 * 결과값은 기존 단건 순차 호출과 동일하다. 실패 시에도 각 배치 함수 자체가
 * 원문 폴백을 보장하므로 여기서 별도 예외 처리는 불필요하다.
 */
async function buildNewKeywordLocalizationMap(
  keywords: string[]
): Promise<Map<string, { ko: string; en: string }>> {
  const map = new Map<string, { ko: string; en: string }>();
  if (keywords.length === 0) return map;

  // 동일 키워드 재호출 방지: 중복 제거(원 순서 보존)
  const uniqueKeywords = Array.from(new Set(keywords));

  const koreanOrigin: string[] = [];
  const nonKoreanOrigin: string[] = [];
  for (const kw of uniqueKeywords) {
    if (hasKoreanText(kw.trim() || kw)) {
      koreanOrigin.push(kw);
    } else {
      nonKoreanOrigin.push(kw);
    }
  }

  const [enForKorean, kwTypes] = await Promise.all([
    koreanOrigin.length > 0
      ? batchTranslateTitles(koreanOrigin, "en")
      : Promise.resolve([] as string[]),
    nonKoreanOrigin.length > 0
      ? classifyKeywordType(nonKoreanOrigin)
      : Promise.resolve([] as KeywordLocaleAction[]),
  ]);

  koreanOrigin.forEach((kw, i) => {
    const fallback = kw.trim() || kw;
    map.set(kw, { ko: fallback, en: enForKorean[i] ?? fallback });
  });

  const translateGroup: string[] = [];
  const naturalGroup: string[] = [];
  const keepGroup: string[] = [];
  nonKoreanOrigin.forEach((kw, i) => {
    const type = kwTypes[i] ?? "keep";
    if (type === "translate") translateGroup.push(kw);
    else if (type === "natural") naturalGroup.push(kw);
    else keepGroup.push(kw);
  });

  const [translatedKo, naturalKo] = await Promise.all([
    translateGroup.length > 0
      ? batchTranslateTitles(translateGroup, "ko")
      : Promise.resolve([] as string[]),
    naturalGroup.length > 0
      ? naturalizeKeywordKo(naturalGroup)
      : Promise.resolve([] as string[]),
  ]);

  translateGroup.forEach((kw, i) => {
    const fallback = kw.trim() || kw;
    map.set(kw, { ko: translatedKo[i] ?? fallback, en: fallback });
  });
  naturalGroup.forEach((kw, i) => {
    const fallback = kw.trim() || kw;
    map.set(kw, { ko: naturalKo[i] ?? fallback, en: fallback });
  });
  keepGroup.forEach((kw) => {
    const fallback = kw.trim() || kw;
    map.set(kw, { ko: fallback, en: fallback });
  });

  return map;
}

async function localizeTitlesBilingually(
  titles: string[]
): Promise<Array<{ ko: string; en: string }>> {
  if (titles.length === 0) return [];

  const result = titles.map((title) => ({ ko: title, en: title }));
  const needsKoIndexes: number[] = [];
  const needsEnIndexes: number[] = [];

  for (let i = 0; i < titles.length; i++) {
    if (hasKoreanText(titles[i])) {
      needsEnIndexes.push(i);
    } else {
      needsKoIndexes.push(i);
    }
  }

  const [translatedKo, translatedEn] = await Promise.all([
    needsKoIndexes.length > 0
      ? batchTranslateTitles(needsKoIndexes.map((i) => titles[i]), "ko")
      : Promise.resolve([]),
    needsEnIndexes.length > 0
      ? batchTranslateTitles(needsEnIndexes.map((i) => titles[i]), "en")
      : Promise.resolve([]),
  ]);

  needsKoIndexes.forEach((originalIndex, translatedIndex) => {
    result[originalIndex].ko = translatedKo[translatedIndex] ?? titles[originalIndex];
  });

  needsEnIndexes.forEach((originalIndex, translatedIndex) => {
    result[originalIndex].en = translatedEn[translatedIndex] ?? titles[originalIndex];
  });

  return result;
}

async function ensureLocalizedStoredSources(sources: Source[]): Promise<Source[]> {
  if (sources.length === 0) return sources;

  const flags = sources.map((source) => {
    const baseTitle = source.title.trim();
    const baseHasKorean = hasKoreanText(baseTitle);
    const koValue = source.title_ko?.trim() ?? "";
    const enValue = source.title_en?.trim() ?? "";
    return {
      needKo: !koValue || (!baseHasKorean && koValue === baseTitle),
      needEn: !enValue || (baseHasKorean && enValue === baseTitle),
    };
  });
  const needsBackfill = flags.some((flag) => flag.needKo || flag.needEn);
  if (!needsBackfill) return sources;

  const localizedTitles = await localizeTitlesBilingually(sources.map((source) => source.title));
  return sources.map((source, index) => ({
    ...source,
    title_ko: flags[index].needKo
      ? localizedTitles[index].ko
      : source.title_ko,
    title_en: flags[index].needEn
      ? localizedTitles[index].en
      : source.title_en,
  }));
}

// ─── Per-keyword processor ────────────────────────────────────────────────────

/** 이 소식을 어떻게 만들지. 상세 처리를 시작하기 전에 순위 순서대로 정해 둔다. */
interface TopicWork {
  readonly eventContext: EventContext;
  /** 며칠 안에 같은 소식을 다뤘으면 그때의 요약과 출처. */
  readonly stored: (ReusableTopic & {
    readonly sources: readonly Source[];
    readonly originalSources: readonly Source[];
  }) | null;
  /** 저장된 요약을 새 기사로 다시 쓸지. */
  readonly refresh: boolean;
  readonly search: SearchPlan;
  readonly exaSearch: SearchPlan;
  readonly pool?: TavilyPool;
  readonly reserveExa: () => Promise<boolean>;
}

interface TopicContent {
  readonly summaryKo: string;
  readonly summaryEn: string;
  readonly bulletsKo: string;
  readonly bulletsEn: string;
}

const DEFAULT_IMAGE = "/images/default-thumbnail.png";

/** 별칭은 검색에 쓰인다. 다른 제품으로 읽힐 수 있는 이름은 저장하지 않는다. */
function aliasesToStore(keyword: NormalizedKeyword, localized: { ko: string; en: string }): string[] {
  const translated = [localized.ko, localized.en].filter(
    (name) => compareTopicNames(keyword.keyword, name) !== "different"
  );
  return [keyword.keyword, ...keyword.aliases, ...translated];
}

function scoreColumns(item: RankedKeywordWithDelta) {
  return {
    score: item.score.total,
    score_recency: item.score.recency,
    score_frequency: item.score.frequency,
    score_authority: item.score.authority,
    score_velocity: item.score.velocity,
    score_engagement: item.score.engagement,
    score_internal: item.score.internal,
  };
}

type PreparedKeyword = SnapshotEntry & { reused: boolean };

/** 요약과 출처 없이 이름과 순위만 준비한다. */
async function prepareLightweightKeyword(
  item: RankedKeywordWithDelta,
  localizationPrebatchMap: Map<string, { ko: string; en: string }>
): Promise<PreparedKeyword> {
  const localized = await ensureLocalizedKeyword(
    item.keyword.keyword,
    undefined,
    undefined,
    localizationPrebatchMap
  );
  return {
    reused: false,
    aliases: aliasesToStore(item.keyword, localized),
    sources: [],
    keyword: {
      keyword_id: item.keyword.keywordId,
      keyword: item.keyword.keyword,
      keyword_ko: localized.ko,
      keyword_en: localized.en,
      rank: item.rank,
      delta_rank: item.deltaRank,
      is_new: item.isNew,
      ...scoreColumns(item),
      summary_short: "",
      summary_short_en: "",
      bullets_ko: "[]",
      bullets_en: "[]",
      primary_type: "news",
      top_source_title: null,
      top_source_title_ko: null,
      top_source_title_en: null,
      top_source_url: null,
      top_source_domain: null,
      top_source_image_url: null,
    },
  };
}

async function reuseStoredTopic(
  item: RankedKeywordWithDelta,
  stored: NonNullable<TopicWork["stored"]>,
  localizationPrebatchMap: Map<string, { ko: string; en: string }>
): Promise<PreparedKeyword> {
  const kw = item.keyword;
  const localizedKeyword = await ensureLocalizedKeyword(
    kw.keyword,
    stored.keyword.keyword_ko,
    stored.keyword.keyword_en,
    localizationPrebatchMap
  );
  const localizedSources = await ensureLocalizedStoredSources([...stored.sources]);
  const { primaryType, topSource } = resolveSnapshotSource(localizedSources, kw.keyword, {
    summaryKo: stored.keyword.summary_short,
    summaryEn: stored.keyword.summary_short_en,
    previousUrl: stored.keyword.top_source_url,
  });
  recordDiagnostic("cache", "reused", {
    cacheSnapshotAgeHours: Math.max(0, Math.floor((Date.now() - stored.writtenAt.getTime()) / 3_600_000)),
  });
  observeSources(localizedSources, stored.keyword.summary_short, topSource?.url);

  console.log(`[snapshot] [REUSE] ${kw.keyword} (rank ${item.rank})`);
  return {
    reused: true,
    aliases: aliasesToStore(kw, localizedKeyword),
    sources: localizedSources.map((src) => ({
      type: src.type,
      title: src.title,
      url: src.url,
      domain: src.domain,
      published_at_utc: src.published_at_utc,
      snippet: src.snippet,
      image_url: src.image_url,
      title_ko: src.title_ko,
      title_en: src.title_en,
      provider: src.provider,
    })),
    keyword: {
      keyword_id: kw.keywordId,
      keyword: kw.keyword,
      keyword_ko: localizedKeyword.ko,
      keyword_en: localizedKeyword.en,
      rank: item.rank,
      delta_rank: item.deltaRank,
      is_new: false,
      ...scoreColumns(item),
      summary_short: stored.keyword.summary_short,
      summary_short_en: stored.keyword.summary_short_en,
      bullets_ko: stored.keyword.bullets_ko,
      bullets_en: stored.keyword.bullets_en,
      primary_type: primaryType,
      top_source_title: topSource?.title ?? null,
      top_source_title_ko: topSource?.title_ko ?? topSource?.title ?? null,
      top_source_title_en: topSource?.title_en ?? topSource?.title ?? null,
      top_source_url: topSource?.url ?? null,
      top_source_domain: topSource?.domain ?? null,
      top_source_image_url: topSource?.image_url ?? null,
    },
  };
}

function toStoredTavilySource(source: Source): TavilySource {
  return {
    title: source.title,
    url: source.url,
    domain: source.domain,
    snippet: source.snippet ?? "",
    imageUrl: source.image_url === DEFAULT_IMAGE ? null : source.image_url,
    publishedAt: source.published_at_utc ? new Date(source.published_at_utc).toISOString() : null,
    type: source.type === "social" || source.type === "data" ? source.type : "news",
    provider: (source.provider ?? undefined) as TavilySource["provider"],
  };
}

function toSummaryArticle(source: TavilySource): SummaryArticle {
  return {
    title: source.title,
    text: source.excerpt ?? source.snippet,
    domain: source.domain,
    publishedAt: source.publishedAt,
  };
}

const MAX_SUMMARY_ARTICLES = 6;
const MAX_SUMMARY_BACKGROUND = 6;

async function writeContent(
  keyword: string,
  eventContext: EventContext,
  sources: readonly TavilySource[]
): Promise<TopicContent | null> {
  const articles = publishedOriginArticles(eventContext, sources);
  const newsUrls = new Set(articles.map((article) => normalizeUrlKey(article.url)));
  const earlierNews = sources.filter(
    (source) => source.provider === "origin" && !newsUrls.has(normalizeUrlKey(source.url))
  );
  const background = sources.filter((source) => source.provider !== "origin");
  const fullTexts = await fetchTopSourceFullTexts(
    [
      ...articles,
      ...background.filter((source) => source.type === "news"),
      ...earlierNews,
      ...background,
    ],
    2
  );
  const summary = await writeTopicSummary({
    keyword,
    articles: [
      ...articles.map((article) => ({ ...article, text: article.excerpt })),
      ...earlierNews.map(toSummaryArticle),
    ].slice(0, MAX_SUMMARY_ARTICLES),
    background: background.slice(0, MAX_SUMMARY_BACKGROUND).map(toSummaryArticle),
    fullTexts,
  });
  return summary && {
    summaryKo: summary.ko.summary,
    summaryEn: summary.en.summary,
    bulletsKo: JSON.stringify(summary.ko.bullets),
    bulletsEn: JSON.stringify(summary.en.bullets),
  };
}

async function processKeyword(
  item: RankedKeywordWithDelta,
  work: TopicWork,
  allowExternalEnrichment: boolean,
  localizationPrebatchMap: Map<string, { ko: string; en: string }>
): Promise<PreparedKeyword> {
  const kw = item.keyword;
  const { stored, eventContext } = work;

  if (stored && !work.refresh) {
    return reuseStoredTopic(item, stored, localizationPrebatchMap);
  }
  if (!allowExternalEnrichment) {
    recordDiagnostic("enrichment", "disabled");
    return prepareLightweightKeyword(item, localizationPrebatchMap);
  }

  console.log(`[snapshot] [${stored ? "REFRESH" : "NEW"}] ${kw.keyword} (rank ${item.rank})`);
  // 다시 쓰는 소식은 이미 조사한 출처에 새 기사만 더한다. 유료 검색은 처음 한 번뿐이다.
  const sourcesMap = stored
    ? mergeOriginSources(eventContext, stored.sources.map(toStoredTavilySource))
    : await collectSources(kw.keyword, eventContext, {
      plan: work.search, pool: work.pool, exaPlan: work.exaSearch, reserveExa: work.reserveExa,
    });
  // 요약·대표 기사 선정에 사용하는 자료를 상세 화면에 실제로 저장할 범위로 맞춘다.
  const sourceEntries = Object.entries(sourcesMap).flatMap(([type, typeItems]) =>
    typeItems.slice(0, 8).filter(source => isArticleLink(source.url)).map((source) => ({ type: type as "news" | "social" | "data", source }))
  );
  const allSources = sourceEntries.map(({ source }) => source);

  const [metadata, written] = await Promise.all([
    batchExtractArticleMetadata(allSources.filter((source) => !source.imageUrl).slice(0, 10).map((source) => source.url)),
    writeContent(kw.keyword, eventContext, allSources),
  ]);
  let recoveredDates = 0;
  for (const source of allSources) {
    const page = metadata.get(source.url);
    source.imageUrl ??= page?.imageUrl ?? null;
    if (!source.publishedAt && page?.publishedAt) {
      source.publishedAt = page.publishedAt;
      recoveredDates++;
    }
  }
  recordDiagnostic("article_publication_time", recoveredDates ? "ok" : "empty", {
    inputCount: metadata.size, outputCount: recoveredDates,
  });
  if (!written && stored && !isPlaceholderSummary(stored.keyword)) {
    // 새로 쓰지 못했으면 전에 쓴 글을 그대로 둔다. 다음 회차에 다시 시도한다.
    return reuseStoredTopic(item, stored, localizationPrebatchMap);
  }

  const localizedKeyword = await ensureLocalizedKeyword(
    kw.keyword,
    stored?.keyword.keyword_ko,
    stored?.keyword.keyword_en,
    localizationPrebatchMap
  );
  const { primaryType, topSource } = resolveSnapshotSource(allSources, kw.keyword, written ?? undefined);

  // 소스 제목 번역 (배치). 이미 번역해 둔 제목은 다시 번역하지 않는다.
  const localizedByUrl = new Map(
    (stored?.sources ?? []).flatMap((source) =>
      source.title_ko && source.title_en
        ? [[source.url, { ko: source.title_ko, en: source.title_en }] as const]
        : []
    )
  );
  const untranslated = allSources.filter(
    (source, index, list) =>
      !localizedByUrl.has(source.url) && list.findIndex((other) => other.url === source.url) === index
  );
  const localizedTitles = await localizeTitlesBilingually(untranslated.map((source) => source.title));
  untranslated.forEach((source, index) => localizedByUrl.set(source.url, localizedTitles[index]));
  const topTitle = topSource ? localizedByUrl.get(topSource.url) : undefined;

  // AI가 글을 쓰지 못했으면 꾸며 낸 문장 대신 대표 기사 제목을 보여 준다.
  const content: TopicContent = written ?? {
    summaryKo: topTitle?.ko ?? "",
    summaryEn: topTitle?.en ?? "",
    bulletsKo: "[]",
    bulletsEn: "[]",
  };
  observeSources(allSources, content.summaryKo, topSource?.url);

  return {
    reused: false,
    aliases: aliasesToStore(kw, localizedKeyword),
    sources: sourceEntries.map(({ type, source }) => ({
      type,
      title: source.title,
      url: source.url,
      domain: source.domain,
      published_at_utc: source.publishedAt,
      snippet: source.snippet || null,
      image_url: source.imageUrl ?? DEFAULT_IMAGE,
      title_ko: localizedByUrl.get(source.url)?.ko ?? source.title,
      title_en: localizedByUrl.get(source.url)?.en ?? source.title,
      provider: source.provider ?? null,
    })),
    keyword: {
      keyword_id: kw.keywordId,
      keyword: kw.keyword,
      keyword_ko: localizedKeyword.ko,
      keyword_en: localizedKeyword.en,
      rank: item.rank,
      delta_rank: item.deltaRank,
      is_new: stored ? false : item.isNew,
      ...scoreColumns(item),
      summary_short: content.summaryKo,
      summary_short_en: content.summaryEn,
      bullets_ko: content.bulletsKo,
      bullets_en: content.bulletsEn,
      primary_type: primaryType,
      top_source_title: topSource?.title ?? null,
      top_source_title_ko: topTitle?.ko ?? null,
      top_source_title_en: topTitle?.en ?? null,
      top_source_url: topSource?.url ?? null,
      top_source_domain: topSource?.domain ?? null,
      top_source_image_url: topSource?.imageUrl ?? null,
    },
  };
}

/** 저장된 출처에서 이 소식을 다루지 않는 원본 기사를 뺀다. 예전의 헐거운 짝짓기로 섞여 든 것들이다. */
function dropUnrelatedOrigins(keyword: string, sources: readonly Source[]): Source[] {
  const names = buildEvidenceNames(keyword, []);
  return sources.filter((source) => {
    if (source.provider !== "origin") return true;
    const article = prepareArticle({ title: source.title, summary: source.snippet ?? "" });
    return classifyEvidence(names, article) !== "none" || sharesSpecificWord(names, article);
  });
}

interface SearchHealth {
  eligibility: string[];
  tavily: ReturnType<TavilyPool["stats"]>;
  exaReserved: number;
  exaDenied: number;
}

/** 상위 소식마다 다시 쓸지, 이어 쓸지, 새로 조사할지와 유료 검색 횟수를 정한다. */
async function planTopicWork(
  ranked: readonly RankedKeywordWithDelta[],
  allItems: readonly RssItem[],
  history: readonly Snapshot[],
  now: Date
): Promise<{ workById: Map<string, TopicWork>; searchHealth: () => SearchHealth }> {
  const reusable = indexReusableTopics(
    await getSummarizedKeywords(history.map((snapshot) => snapshot.snapshot_id)),
    now
  );
  const drafts = await Promise.all(
    ranked.map(async ({ keyword }) => {
      const topic = reusable.get(parseTopicIdentity(keyword.keyword).key);
      const eventContext = buildEventContext(keyword, allItems);
      if (!topic) return { keyword, eventContext, stored: null };
      const originalSources = await getSourcesByKeyword(topic.keyword.snapshot_id, topic.keyword.keyword_id);
      const sources = dropUnrelatedOrigins(keyword.keyword, originalSources);
      const isUsable =
        sources.length > 0 &&
        sources.every(isAllowedEvidence) &&
        isAllowedEvidence({
          url: topic.keyword.top_source_url ?? "",
          domain: topic.keyword.top_source_domain ?? "",
        });
      return { keyword, eventContext, stored: isUsable ? { ...topic, sources, originalSources } : null };
    })
  );

  const refreshIds = selectRefreshes(
    drafts.flatMap(({ keyword, eventContext, stored }) =>
      stored
        ? [{
            keywordId: keyword.keywordId,
            writtenAt: stored.writtenAt,
            isPlaceholder: isPlaceholderSummary(stored.keyword),
            storedOriginUrls: stored.sources
              .filter((source) => source.provider === "origin")
              .map((source) => normalizeUrlKey(source.url)),
            articles: eventContext.articles.map((article) => ({
              url: normalizeUrlKey(article.url),
              publishedAt: article.publishedAt,
            })),
          }]
        : []
    ),
    now
  );

  const needs = drafts
    .filter(({ stored }) => stored === null)
    .map(({ keyword, eventContext }) => ({
      keywordId: keyword.keywordId,
      originDomainCount: new Set(eventContext.articles.map((article) => article.domain)).size,
    }));
  const { available, remaining, eligibility = [] } = needs.length
    ? await checkTavilyCredits(await pausedSearchKeys(), undefined, pauseSearchKey)
    : { available: [], remaining: 0, eligibility: [] };
  const tavilyCredits = calculateRunCredits({ remaining, now, runsPerDay: resolveScheduleUtc().length });
  const pool = tavilyCredits > 0 ? createTavilyPool(available, pauseSearchKey) : undefined;
  const exaLimit = isExaEnabled() ? EXA_SEARCHES_PER_RUN : 0;
  const reserve = createExaReservation(reserveExaSearch);
  let exaReserved = 0;
  let exaDenied = 0;
  const reserveExa = async () => {
    const allowed = await reserve();
    if (allowed) exaReserved++;
    else exaDenied++;
    return allowed;
  };
  const credits = pool ? tavilyCredits : exaLimit;
  const searches = allocateSearches(needs, credits);
  const exaSearches = allocateSearches(needs, Math.min(credits, exaLimit));
  const planned = [...searches.values()].reduce(
    (sum, plan) => sum + Number(plan.broad) + Number(plan.community),
    0
  );
  console.log(
    `[snapshot] Topic plan: new=${needs.length}, refresh=${refreshIds.size}, reuse=${drafts.length - needs.length - refreshIds.size}; ` +
      `paid searches=${planned}/${credits} via ${pool ? "tavily" : exaLimit ? "exa" : "none"}`
  );

  return {
    searchHealth: () => ({ eligibility, tavily: pool?.stats() ?? [], exaReserved, exaDenied }),
    workById: new Map(
      drafts.map(({ keyword, eventContext, stored }) => [
        keyword.keywordId,
        {
          eventContext,
          stored,
          refresh: refreshIds.has(keyword.keywordId),
          search: searches.get(keyword.keywordId) ?? NO_SEARCH,
          exaSearch: exaSearches.get(keyword.keywordId) ?? NO_SEARCH,
          pool, reserveExa,
        },
      ])
    ),
  };
}

// ─── Main pipeline ────────────────────────────────────────────────────────────

interface RunSnapshotPipelineOptions {
  mode?: PipelineMode;
  run?: import("../db/pipeline-guards").RunSlot;
}

async function runSnapshotPipelineInternal(
  options: RunSnapshotPipelineOptions = {}
): Promise<{
  snapshotId: string;
  keywordCount: number;
  reusedCount: number;
  totalCount: number;
  candidateCount: number;
  incompleteDetails: number;
  missedSlots: number;
  searchHealth: SearchHealth;
  sourceDates: Awaited<ReturnType<typeof persistSnapshot>>;
  collectionActivity: Record<string, CollectionActivity>;
  publicationReview: ReturnType<typeof reviewPublication>;
  sourceHealth: (Pick<SourceResult, "key" | "status" | "partCount" | "problemCount" | "failures"> & { count: number })[];
  mode: PipelineMode;
}> {
  const mode: PipelineMode = "realtime";
  const profile = await resolveRuntimeProfile(mode);
  const startedAt = Date.now();
  console.log(`[snapshot] Pipeline started (mode=${mode})`);
  console.log(
    `[snapshot] Config: mode=${mode}, detailedLimit=${profile.detailedKeywordLimit}, keywordConcurrency=${KEYWORD_CONCURRENCY}, lightweightConcurrency=${LIGHTWEIGHT_CONCURRENCY}, scheduleUtc=${profile.scheduleUtc.map((slot) => `${String(slot.hour).padStart(2, "0")}:${String(slot.minute).padStart(2, "0")}`).join(",")}, recencyHalfLifeHours=${profile.scoring.recencyHalfLifeHours}, velocityWindow=${profile.scoring.velocityRecentWindowHours}h+${profile.scoring.velocityBaselineWindowHours}h, enrichmentForNew=${profile.allowExternalEnrichmentForNewKeywords}`
  );

  // 히스토리 범위: 최근 16개 스냅샷 (cron 4x/day × 4일) — appearances >= 8·12 패널티 도달 가능
  const HISTORY_SNAPSHOTS = 16;
  const historySnapshots = await getRecentSnapshots(HISTORY_SNAPSHOTS, mode);
  const prevSnapshot = historySnapshots[0] ?? null; // delta rank 계산용

  // 1) 전체 소스 병렬 수집
  console.log("[snapshot] Step 1: Collecting items from all sources...");
  const sourceStates = await getSourceIngestionStates();
  const sourceStateMap = new Map<string, SourceIngestionState>(
    sourceStates.map((state) => [state.source_key, state])
  );
  const sourceResults = await Promise.all(
    SOURCE_PLANS.map((plan) => collectWithIncrementalWindow(profile, plan, sourceStateMap))
  );
  logSourceResults(sourceResults);

  const seenUrls = new Set<string>();
  const allItems = sourceResults
    .flatMap((result) => result.items)
    // KORAIA와 변경 기록은 같은 페이지의 서로 다른 앵커를 개별 소식으로 쓴다.
    .filter((item) => !seenUrls.has(item.link) && seenUrls.add(item.link));
  console.log(`[snapshot] Got ${allItems.length} unique items`);

  // 2~3) 키워드 추출 + 정규화 (AI 클러스터링)
  console.log("[snapshot] Step 2-3: Normalizing keywords...");
  const extractedKeywords = await normalizeKeywords(allItems, { mode });
  console.log(`[snapshot] Got ${extractedKeywords.length} normalized keywords`);

  // 2-4) 지난 회차와 같은 소식이면 그때의 이름표(keyword_id)를 이어받는다. 자세한 기준은
  // topic_identity.ts에 있다. 버전·등급·제품 단어가 다르면 새 이름표를 쓴다.
  const { resolved: normalizedKeywords, remappedCount } = resolveCanonicalKeywordIds(
    extractedKeywords,
    buildCanonicalIdIndex(await getRecentKeywordNames(KEYWORD_NAME_HISTORY_DAYS))
  );
  console.log(
    `[snapshot] Canonical ID resolution: ${remappedCount}/${extractedKeywords.length} keywords remapped to existing canonical IDs`
  );
  const activeManualKeywords = await getActiveManualKeywords(mode);
  const activeManualKeywordKeySet = new Set<string>(
    activeManualKeywords.map((row) => normalizeManualKeywordLookupKey(row.keyword))
  );
  const rankingLimit = Math.min(
    60,
    Math.max(RANKING_CANDIDATE_LIMIT, activeManualKeywords.length + 10)
  );
  const candidateLimit = Math.min(
    Math.max(rankingLimit * 3, 40),
    Math.max(normalizedKeywords.length, rankingLimit)
  );
  console.log(
    `[snapshot] Manual keywords: active=${activeManualKeywords.length}, rankingLimit=${rankingLimit}, candidateLimit=${candidateLimit}`
  );

  // 4~6) 스코어링 + Top N 선별
  console.log("[snapshot] Step 4-6: Scoring and ranking...");
  const ranked = rankKeywords(normalizedKeywords, {
    limit: candidateLimit,
    sourceItems: allItems,
    profile: profile.scoring,
  });
  const policyMetaByKeywordId = buildKeywordPolicyMap(normalizedKeywords, allItems);
  const policyDeltaByKeywordId = new Map<string, number>();
  const rankedWithPolicy = ranked
    .map((item) => {
      const meta = policyMetaByKeywordId.get(item.keyword.keywordId);
      const delta = meta ? calculateKeywordPolicyDelta(item, meta) : 0;
      policyDeltaByKeywordId.set(item.keyword.keywordId, delta);
      return applyInternalDelta(item, delta);
    })
    .sort((a, b) => b.score.total - a.score.total);
  const dedupedRanked = suppressVersionFamilyDuplicates(
    rankedWithPolicy,
    policyMetaByKeywordId
  ).sort((a, b) => b.score.total - a.score.total);

  // 이전 스냅샷 rank 조회
  const previousRankByTopic = indexRanksByTopic(
    prevSnapshot ? await getTopKeywords(prevSnapshot.snapshot_id, 60) : []
  );
  const previousRankOf = (keyword: string) =>
    previousRankByTopic.get(parseTopicIdentity(keyword).key) ?? null;
  const rankedWithHistory: RankedKeywordWithDelta[] = dedupedRanked.map((item) => {
    const prevRank = previousRankOf(item.keyword.keyword);
    return {
      ...item,
      deltaRank: prevRank === null ? 0 : prevRank - item.rank,
      isNew: prevRank === null,
    };
  });

  const historyTop = await Promise.all(historySnapshots.map((snapshot) => getTopKeywords(snapshot.snapshot_id, 10)));
  const seriesHistoryOf = buildSeriesHistory(historyTop);
  const historyByKeywordId = new Map<string, RankingHistoryStats>(
    rankedWithHistory.map(({ keyword }) => [keyword.keywordId, seriesHistoryOf(keyword.keyword)])
  );

  const stabilityDeltaByKeywordId = new Map<string, number>();
  const rankedWithStability = rankedWithHistory
    .map((item) => {
      const delta = calculateStabilityDelta(
        item,
        historyByKeywordId.get(item.keyword.keywordId)
      );
      stabilityDeltaByKeywordId.set(item.keyword.keywordId, delta);
      return applyInternalDelta(item, delta);
    })
    .sort((a, b) => b.score.total - a.score.total);

  // 네이버 데이터랩 검색 관심도 보정.
  // "실시간" 탭이 표본 1~2건짜리 소스만으로 순위를 매겨 노이즈에 취약한 문제를
  // 보완하되, 발굴 단계에는 절대 관여하지 않는다 — 이미 스코어링을 마친 상위
  // M개만 조회 대상으로 잘라 그 제약을 코드 레벨에서 강제한다.
  const datalabConfig = resolveDatalabConfig();
  const topCandidateSurfaces = rankedWithStability
    .slice(0, datalabConfig.candidateLimit)
    .map((item) => item.keyword.keyword);
  let searchInterestByKeyword = new Map<string, number>();
  if (mode === "realtime" && datalabConfig.enabled && topCandidateSurfaces.length > 0) {
    try {
      searchInterestByKeyword = await getSearchInterest(topCandidateSurfaces, {
        config: datalabConfig,
      });
    } catch (error) {
      // getSearchInterest는 내부에서 모든 실패를 삼키도록 만들었지만, 파이프라인
      // 전체가 외부 API에 인질로 잡히는 일이 없도록 호출부에서도 방어한다.
      // 빈 맵 → 모든 델타 0 → 기존 랭킹 그대로.
      console.warn("[snapshot] search interest lookup failed", describeError(error));
    }
  }
  const searchInterestDeltaByKeywordId = new Map<string, number>();
  const rankedWithSearchInterest = datalabConfig.applyRanking && searchInterestByKeyword.size > 0
    ? applySearchInterestDeltas(rankedWithStability, searchInterestByKeyword, searchInterestDeltaByKeywordId)
    : rankedWithStability;
  const boostedCount = [...searchInterestDeltaByKeywordId.values()].filter(
    (delta) => delta !== 0
  ).length;
  if (mode === "realtime" && datalabConfig.enabled) console.log(
    `[snapshot] Search interest: looked up ${topCandidateSurfaces.length} candidates, ` +
      `${searchInterestByKeyword.size} with data, ${boostedCount} boosted`
  );

  const qualityFlags = parseRankingQualityFlags();
  const qualityReasonsByKeywordId = new Map<string, readonly string[]>();
  const rankedWithQuality = rankedWithSearchInterest
    .map((item) => {
      const isManual = keywordLookupKeys(item).some((key) =>
        activeManualKeywordKeySet.has(key)
      );
      const decision = evaluateRankingQualityCandidate(
        buildRankingQualityCandidate(
          item,
          allItems,
          historyByKeywordId.get(item.keyword.keywordId),
          isManual
        ),
        qualityFlags
      );
      qualityReasonsByKeywordId.set(item.keyword.keywordId, decision.reasons);
      return applyInternalDelta(item, decision.appliedDelta);
    })
    .sort((a, b) => b.score.total - a.score.total);

  const manualPriority = applyManualKeywordPriority(
    mode,
    rankedWithQuality,
    activeManualKeywords,
    {
      internalBonus: MANUAL_KEYWORD_INTERNAL_BONUS,
      totalBonus: MANUAL_KEYWORD_TOTAL_BONUS,
    }
  );
  // 시험판·패치 소식은 순위에서 빼고 맨 뒤에 둔다. 앱, 위젯, 알림이 같은 순위를 쓴다.
  const { ranked: rankedStories, devReleases } = separateDevReleases(
    manualPriority.items.slice(0, rankingLimit),
    allItems,
    (item) => keywordLookupKeys(item).some((key) => activeManualKeywordKeySet.has(key))
  );
  const devReleaseIds = new Set(devReleases.map((item) => item.keyword.keywordId));
  const finalRanked = [...rankedStories, ...devReleases].map((item, idx) => {
    const nextRank = idx + 1;
    const prevRank = previousRankOf(item.keyword.keyword);
    return {
      ...item,
      rank: nextRank,
      isNew: prevRank === null,
      deltaRank:
        prevRank === null || devReleaseIds.has(item.keyword.keywordId)
          ? 0
          : prevRank - nextRank,
    };
  });

  if (finalRanked.length === 0) {
    throw new Error(
      "[snapshot] No ranked keywords generated; aborting snapshot write to avoid empty snapshot."
    );
  }
  recordDiagnostic("ranking", "ok", { inputCount: allItems.length, outputCount: finalRanked.length });

  const now = new Date();
  // 묶인 소식도 점수로 상위에 들었던 것은 펼쳤을 때 읽을 요약과 출처를 만든다.
  const detailedIds = new Set(
    [
      ...rankedStories.slice(0, profile.detailedKeywordLimit),
      ...manualPriority.items
        .slice(0, profile.detailedKeywordLimit)
        .filter((item) => devReleaseIds.has(item.keyword.keywordId)),
    ].map((item) => item.keyword.keywordId)
  );
  const detailedRanked = finalRanked.filter((item) => detailedIds.has(item.keyword.keywordId));
  const lightweightRanked = finalRanked.filter((item) => !detailedIds.has(item.keyword.keywordId));

  // 7) 소식마다 할 일을 먼저 정한다. 유료 검색을 순위 순서대로 나눠 주고, 새 키워드의 이름
  // 번역을 한 번에 모아 부르기 위해서다.
  const protectedRanks = new Set(detailedRanked.filter(item =>
    devReleaseIds.has(item.keyword.keywordId) ||
    keywordLookupKeys(item).some(key => activeManualKeywordKeySet.has(key)),
  ).map(item => item.rank));
  const beforeSearch = observe(() => reviewStories(detailedRanked.map(item =>
    matchedSubject(item, allItems, protectedRanks.has(item.rank)),
  )));
  const { workById, searchHealth } = await planTopicWork(detailedRanked, allItems, historySnapshots, now);
  const newDetailedKeywordTexts = detailedRanked
    .filter((item) => !workById.get(item.keyword.keywordId)?.stored)
    .map((item) => item.keyword.keyword);
  const lightweightKeywordTexts = lightweightRanked.map((item) => item.keyword.keyword);
  const localizationPrebatchMap = await buildNewKeywordLocalizationMap([
    ...newDetailedKeywordTexts,
    ...lightweightKeywordTexts,
  ]);

  // 8) 상세 키워드 처리 — 병렬 실행
  console.log(
    `[snapshot] Step 8: Processing top ${detailedRanked.length} keywords in parallel...`
  );
  const kwResults = await mapWithConcurrency(
    detailedRanked,
    KEYWORD_CONCURRENCY,
    (item) => {
      const isManual = keywordLookupKeys(item).some((key) => activeManualKeywordKeySet.has(key));
      return withKeywordDiagnostics(item.keyword.keywordId, () => processKeyword(
        item,
        workById.get(item.keyword.keywordId)!,
        profile.allowExternalEnrichmentForNewKeywords || isManual,
        localizationPrebatchMap
      ));
    }
  );

  console.log("[search] key activity", searchHealth());

  // 9) 나머지 키워드는 검색 화면 노출용으로 준비한다.
  console.log("[snapshot] Step 9: Preparing lightweight keywords for search chips...");
  const lightweightResults = await mapWithConcurrency(
    lightweightRanked,
    LIGHTWEIGHT_CONCURRENCY,
    (item) => prepareLightweightKeyword(item, localizationPrebatchMap)
  );

  const prepared = [...kwResults, ...lightweightResults].map((result) => {
    if (result.status === "rejected") {
      throw new Error("Snapshot preparation failed", { cause: result.reason });
    }
    const entry = result.value;
    if (devReleaseIds.has(entry.keyword.keyword_id)) {
      entry.keyword.group_key = DEV_RELEASE_GROUP_KEY;
    }
    return entry;
  }).sort((a, b) => a.keyword.rank - b.keyword.rank);
  if (prepared.length !== finalRanked.length) throw new Error("Snapshot preparation was incomplete");
  const entries = withReviewedSpellings(prepared, protectedRanks);
  const keywordCount = kwResults.length;
  const incompleteDetails = entries.filter(({ keyword, sources }) =>
    detailedIds.has(keyword.keyword_id) &&
    (!sources.length || !keyword.summary_short.trim() || !keyword.summary_short_en.trim())
  ).length;
  if (!keywordCount || incompleteDetails === keywordCount) {
    throw new Error("No complete detailed keywords to publish");
  }
  if (incompleteDetails) console.warn(`[snapshot] incompleteDetails=${incompleteDetails}/${keywordCount}`);
  const reusedCount = entries.filter((entry) => entry.reused).length;
  const lightweightCount = lightweightResults.length;
  const publishedAt = new Date();
  const { snapshotId, nextUpdateAt } = publicationTimes(publishedAt, profile.scheduleUtc);
  setDiagnosticSnapshot(snapshotId);
  const manualKeywordKeySet = new Set<string>(
    activeManualKeywords.map((row) => normalizeManualKeywordLookupKey(row.keyword))
  );
  const candidates = finalRanked.map((item) => ({
    keyword: item.keyword.keyword,
    keyword_normalized: item.keyword.keywordId,
    score_recency: item.score.recency,
    score_frequency: item.score.frequency,
    score_authority: item.score.authority,
    score_velocity: item.score.velocity,
    score_engagement: item.score.engagement,
    score_internal: calculateFixedCandidateBonus(
      item.score,
      profile.scoring.weights
    ),
    total_score: item.score.total,
    source_count: item.keyword.candidates.domains.size,
    top_source_title: entries[item.rank - 1].keyword.top_source_title,
    top_source_domain: entries[item.rank - 1].keyword.top_source_domain ?? [...item.keyword.candidates.domains][0] ?? null,
    is_manual: keywordLookupKeys(item).some((key) => manualKeywordKeySet.has(key)),
    ...buildRankingCandidateDebug({
      policyDelta: policyDeltaByKeywordId.get(item.keyword.keywordId) ?? 0,
      qualityReasons: qualityReasonsByKeywordId.get(item.keyword.keywordId) ?? [],
      stabilityDelta: stabilityDeltaByKeywordId.get(item.keyword.keywordId) ?? 0,
      manualDelta: manualPriority.manualDeltaByKeywordId.get(item.keyword.keywordId) ?? 0,
      isInsertedManual: manualPriority.insertedKeywordIds.has(item.keyword.keywordId),
      meta: policyMetaByKeywordId.get(item.keyword.keywordId) ?? null,
    }),
  }));
  const sourceDates = await persistSnapshot({
    snapshot_id: snapshotId,
    pipeline_mode: mode,
    updated_at_utc: publishedAt.toISOString(),
    next_update_at_utc: nextUpdateAt,
  }, entries, sourceResults.flatMap(result => result.checkpoints ?? []), candidates, options.run);
  const candidateCount = candidates.length;
  recordDiagnostic("candidates", candidateCount === entries.length ? "ok" : "failure", {
    inputCount: entries.length, outputCount: candidateCount,
  });
  const missedSlots = missedPublicationSlots(prevSnapshot?.updated_at_utc, publishedAt, profile.scheduleUtc);
  if (missedSlots > 0) console.warn(`[snapshot] missedSlots=${missedSlots} before ${snapshotId}`);
  const elapsedMs = Date.now() - startedAt;
  recordDiagnostic("publication", "ok", { keywordCount, reusedCount, durationMs: elapsedMs });
  console.log(
    `[snapshot] Pipeline complete: mode=${mode}, snapshotId=${snapshotId}, keywords=${keywordCount} (reused=${reusedCount}, new=${keywordCount - reusedCount}, lightweight=${lightweightCount}), elapsedMs=${elapsedMs}`
  );
  return {
    snapshotId, keywordCount, reusedCount, mode,
    totalCount: entries.length, candidateCount, incompleteDetails, missedSlots,
    searchHealth: searchHealth(), sourceDates,
    publicationReview: reviewPublication(
      entries.filter(({ keyword }) => detailedIds.has(keyword.keyword_id)), publishedAt, beforeSearch, protectedRanks,
      { snapshots: historySnapshots, top: historyTop, work: workById },
    ),
    collectionActivity: Object.fromEntries(sourceResults.flatMap(
      ({ key, activity }) => activity ? [[key, activity] as const] : [],
    )),
    sourceHealth: sourceResults.map(({ key, status, items, partCount, problemCount, failures }) => ({
      key, status, count: items.length, partCount, problemCount, ...(failures && { failures }),
    })),
  };
}

export async function runSnapshotPipeline(options: RunSnapshotPipelineOptions = {}) {
  return withModelUsage(() => withPipelineDiagnostics(() => runSnapshotPipelineInternal(options)));
}
