import { PRERELEASE_MARK } from "./github_releases_source";
import { applyInternalDelta } from "./manual_priority";
import type { NormalizedKeyword } from "./keywords";
import type { RssItem } from "./rss";

export type VersionKind = "none" | "build" | "patch" | "minor" | "major";
export type KeywordKind =
  | "named_topic"
  | "feature_event"
  | "incident"
  | "version_release"
  | "version_only";

export interface KeywordPolicyMeta {
  familyKey: string;
  familyLabel: string;
  familySource: "repo" | "stem";
  versionKind: VersionKind;
  keywordKind: KeywordKind;
}

export interface RankingHistoryStats {
  appearances: number;
  previousRank: number | null;
}

const MINOR_VARIANT_WORDS = new Set([
  "small",
  "mini",
  "micro",
  "lite",
  "base",
  "core",
  "pro",
  "plus",
  "max",
  "large",
  "turbo",
  "preview",
  "beta",
  "alpha",
]);

const FRAMEWORK_SUFFIXES = new Set([
  "react",
  "vue",
  "svelte",
  "angular",
  "solid",
  "next",
  "nuxt",
  "python",
  "javascript",
  "typescript",
  "java",
  "go",
]);

const FAMILY_TRAILING_NOISE = new Set([
  "release",
  "releases",
  "released",
  "version",
  "versions",
  "update",
  "updates",
  "updated",
  "announcement",
  "announcements",
  "launch",
  "launched",
  "support",
  "integration",
  "integrations",
  ...MINOR_VARIANT_WORDS,
]);

const INCIDENT_HINTS = [
  "outage",
  "incident",
  "degraded",
  "downtime",
  "server down",
  "down",
  "latency",
  "error",
  "errors",
  "bug",
  "bugs",
  "issue",
  "issues",
  "broken",
  "failure",
  "failed",
  "rollback",
  "revert",
  "security",
  "vulnerability",
  "cve",
  "장애",
  "오류",
  "먹통",
  "다운",
  "보안",
];

const FEATURE_HINTS = [
  "memory",
  "import",
  "teams",
  "workflow",
  "workflows",
  "mode",
  "modes",
  "plugin",
  "plugins",
  "extension",
  "extensions",
  "integration",
  "integrations",
  "voice",
  "audio",
  "search",
  "sync",
  "tool calling",
  "filesystem",
  "browser",
  "desktop",
  "mobile",
  "studio",
  "feature",
  "features",
  "support",
  "memory import",
  "기능",
  "지원",
  "연동",
  "통합",
  "음성",
  "보이스",
];

function normalizeSurface(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/([a-z])(\d+(?:\.\d+)?)(?=\b)/gi, "$1 $2")
    .replace(/[_\-·/]+/g, " ")
    .replace(/[“”"'`~!@#$%^&*()+=[\]{}|\\:;<>?,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalizeSurface(text).split(/\s+/).filter(Boolean);
}

function isBuildToken(token: string): boolean {
  return /^b\d{3,}$/i.test(token) || /^build\d{3,}$/i.test(token);
}

function isVersionToken(token: string): boolean {
  return isBuildToken(token) || /^\d+(?:\.\d+){0,2}$/.test(token);
}

function extractGithubRepoFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith("github.com")) return null;
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return `${parts[0]}/${parts[1]}`.toLowerCase();
  } catch {
    return null;
  }
}

function extractGithubRepoHint(item: RssItem): string | null {
  if (item.feedTitle.startsWith("GitHub Release: ")) {
    return item.feedTitle.slice("GitHub Release: ".length).trim().toLowerCase();
  }

  if (item.sourceDomain === "github.com") {
    const repo = extractGithubRepoFromUrl(item.link);
    if (repo) return repo;
  }

  return null;
}

function inferRepoFamily(
  keyword: NormalizedKeyword,
  sourceItems: RssItem[]
): { familyKey: string; familyLabel: string; familySource: "repo" } | null {
  const repoCounts = new Map<string, number>();
  for (const idx of keyword.candidates.matchedItems) {
    const item = sourceItems[idx];
    if (!item) continue;
    const repo = extractGithubRepoHint(item);
    if (!repo) continue;
    repoCounts.set(repo, (repoCounts.get(repo) ?? 0) + 1);
  }

  let bestRepo: string | null = null;
  let bestCount = 0;
  for (const [repo, count] of repoCounts) {
    if (count > bestCount) {
      bestRepo = repo;
      bestCount = count;
    }
  }

  if (!bestRepo) return null;
  return {
    familyKey: `repo:${bestRepo}`,
    familyLabel: bestRepo,
    familySource: "repo",
  };
}

function inferStemFamily(
  keyword: NormalizedKeyword
): { familyKey: string; familyLabel: string; familySource: "stem" } {
  let tokens = tokenize(keyword.keyword);

  if (tokens.length >= 4 && tokens[1] === "org") {
    tokens = tokens.slice(2);
  }

  while (
    tokens.length > 2 &&
    (isVersionToken(tokens[tokens.length - 1]) ||
      FAMILY_TRAILING_NOISE.has(tokens[tokens.length - 1]))
  ) {
    tokens.pop();
  }

  if (tokens.length >= 4 && FRAMEWORK_SUFFIXES.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  const familyWidth =
    tokens.includes("sdk") || tokens.includes("api") || tokens.includes("code")
      ? Math.min(3, tokens.length)
      : Math.min(2, tokens.length);

  const familyTokens = tokens.slice(0, Math.max(1, familyWidth));
  const familyLabel = familyTokens.join(" ").trim() || normalizeSurface(keyword.keyword);

  return {
    familyKey: `stem:${familyLabel}`,
    familyLabel,
    familySource: "stem",
  };
}

export function classifyVersionKind(text: string): VersionKind {
  const raw = text.normalize("NFKC").trim().toLowerCase();
  const normalized = normalizeSurface(text);
  if (!normalized) return "none";

  if (/\bb\d{3,}\b/i.test(raw) || /\bbuild[\s-]*\d{3,}\b/i.test(raw)) {
    return "build";
  }

  const match = normalized.match(/\b\d+(?:\.\d+){0,2}\b/);
  if (!match) return "none";

  const value = match[0];
  const segments = value.split(".");
  if (segments.length >= 3) return "patch";
  if (segments.length === 2) {
    return segments[1] === "0" ? "major" : "minor";
  }
  return "major";
}

function classifyKeywordKind(text: string, versionKind: VersionKind): KeywordKind {
  const normalized = normalizeSurface(text);
  if (!normalized) return "named_topic";

  if (INCIDENT_HINTS.some((hint) => normalized.includes(hint))) {
    return "incident";
  }

  if (FEATURE_HINTS.some((hint) => normalized.includes(hint))) {
    return "feature_event";
  }

  if (versionKind === "none") return "named_topic";

  const tokens = tokenize(text).filter(
    (token) =>
      !isVersionToken(token) &&
      !MINOR_VARIANT_WORDS.has(token) &&
      !FRAMEWORK_SUFFIXES.has(token)
  );

  if (tokens.length <= 3) return "version_only";
  return "version_release";
}

export function inferKeywordPolicyMeta(
  keyword: NormalizedKeyword,
  sourceItems: RssItem[]
): KeywordPolicyMeta {
  const repoFamily = inferRepoFamily(keyword, sourceItems);
  const stemFamily = inferStemFamily(keyword);
  const versionKind = classifyVersionKind(keyword.keyword);
  const keywordKind = classifyKeywordKind(keyword.keyword, versionKind);

  return {
    ...(repoFamily ?? stemFamily),
    versionKind,
    keywordKind,
  };
}

export function buildKeywordPolicyMap(
  keywords: NormalizedKeyword[],
  sourceItems: RssItem[]
): Map<string, KeywordPolicyMeta> {
  const map = new Map<string, KeywordPolicyMeta>();
  for (const keyword of keywords) {
    map.set(keyword.keywordId, inferKeywordPolicyMeta(keyword, sourceItems));
  }
  return map;
}

/** 순위 밖에 한 줄로 묶는 소식의 종류. 앱이 이 값으로 알아보므로 바꾸지 않는다. */
export const DEV_RELEASE_GROUP_KEY = "dev-release";

/**
 * GitHub에 올라온 시험판이거나, 빌드·패치 번호만 오른 버전 소식인지.
 * 4.0 → 5.0 같은 정식 버전과 5.0.0처럼 끝자리가 0인 첫 배포는 해당하지 않는다.
 */
export function isDevRelease(
  keyword: NormalizedKeyword,
  sourceItems: RssItem[]
): boolean {
  const versionKind = classifyVersionKind(keyword.keyword);
  if (versionKind === "none") return false;

  const releases = [...keyword.candidates.matchedItems]
    .map((idx) => sourceItems[idx])
    .filter(
      (item) =>
        item &&
        (item.feedTitle.startsWith("GitHub Release: ") ||
          /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\//.test(item.link))
    );
  if (releases.length === 0) return false;
  if (releases.every((item) => item.title.includes(PRERELEASE_MARK))) return true;

  const firstOfSeries = /\d+\.\d+\.0(?![\d.])/.test(keyword.keyword);
  return versionKind === "build" || (versionKind === "patch" && !firstOfSeries);
}

/** 순서를 지킨 채 순위를 매길 소식과 묶을 소식으로 나눈다. */
export function separateDevReleases<T extends { keyword: NormalizedKeyword }>(
  items: T[],
  sourceItems: RssItem[],
  isPinned: (item: T) => boolean
): { ranked: T[]; devReleases: T[] } {
  const ranked: T[] = [];
  const devReleases: T[] = [];
  for (const item of items) {
    // 운영자가 직접 올린 키워드는 종류와 상관없이 그 자리를 지킨다.
    const grouped = !isPinned(item) && isDevRelease(item.keyword, sourceItems);
    (grouped ? devReleases : ranked).push(item);
  }
  return { ranked, devReleases };
}

export function calculateKeywordPolicyDelta(
  item: {
    keyword: NormalizedKeyword;
    score: {
      authority: number;
      engagement: number;
    };
  },
  meta: KeywordPolicyMeta
): number {
  let delta = 0;
  const evidenceCount = item.keyword.candidates.count - (item.keyword.candidates.supplementalCount ?? 0);

  // Phase 2-A §4.2.2 (PRD 2026-04-23 · audit-B#L194-205): 정책 delta 계수 축소.
  // 사유: 현행 +0.08/+0.06 등이 자연 score(~1.0) 대비 과도해 노이즈 키워드가 과대 부스팅되는 문제.
  if (meta.keywordKind === "incident") delta += 0.02;
  if (meta.keywordKind === "feature_event") delta += 0.02;

  if (meta.keywordKind === "version_release") {
    // 중요한 릴리즈 조건: 권위 있는 소스 OR 여러 도메인 OR 커뮤니티 반응
    const isSignificantRelease =
      item.score.authority >= 0.6 ||
      item.keyword.candidates.domains.size >= 3 ||
      item.score.engagement > 0;

    if (isSignificantRelease) {
      if (meta.versionKind === "major") delta += 0.04;
      else if (meta.versionKind === "minor") delta += 0.02;
      else delta += 0.005;
    } else {
      // 단일 소스 + engagement 없는 낮은 단위 릴리즈 → 기존 수준 유지
      delta += 0.005;
    }
  } else {
    if (meta.versionKind === "major") delta += 0.01;
  }

  if (meta.versionKind === "patch") delta -= 0.02;
  if (meta.versionKind === "build") delta -= 0.04;

  const isWeakVersionOnly =
    meta.keywordKind === "version_only" &&
    item.keyword.candidates.domains.size < 2 &&
    evidenceCount < 3 &&
    item.score.authority < 0.84 &&
    item.score.engagement < 0.45;

  if (isWeakVersionOnly) delta -= 0.04;

  // 단일 소스 + engagement 없음 + 낮은 authority + 매칭 기사 1개 → generic 단발 기사 패턴
  const isLowSignalSingleSource =
    item.keyword.candidates.domains.size === 1 &&
    item.score.engagement === 0 &&
    item.score.authority <= 0.3 &&
    evidenceCount <= 1;

  if (isLowSignalSingleSource) delta -= 0.14;

  return parseFloat(delta.toFixed(4));
}

export function suppressVersionFamilyDuplicates<T extends {
  keyword: NormalizedKeyword;
  score: { total: number };
}>(
  items: T[],
  metaByKeywordId: Map<string, KeywordPolicyMeta>
): T[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const meta = metaByKeywordId.get(item.keyword.keywordId);
    const familyKey = meta?.familyKey ?? item.keyword.keywordId;
    const current = groups.get(familyKey);
    if (current) {
      current.push(item);
    } else {
      groups.set(familyKey, [item]);
    }
  }

  const keep = new Set<string>();

  for (const group of groups.values()) {
    const strongNonVersion = group.filter((item) => {
      const meta = metaByKeywordId.get(item.keyword.keywordId);
      return meta?.keywordKind === "feature_event" || meta?.keywordKind === "incident";
    });
    const versioned = group
      .filter((item) => {
        const meta = metaByKeywordId.get(item.keyword.keywordId);
        return meta && meta.versionKind !== "none";
      })
      .sort((a, b) => b.score.total - a.score.total);

    if (strongNonVersion.length > 0 && versioned.length > 0) {
      for (const item of group) {
        const meta = metaByKeywordId.get(item.keyword.keywordId);
        if (meta?.versionKind === "none") {
          keep.add(item.keyword.keywordId);
        }
      }
      continue;
    }

    if (versioned.length < 2) {
      for (const item of group) keep.add(item.keyword.keywordId);
      continue;
    }

    for (const item of group) {
      const meta = metaByKeywordId.get(item.keyword.keywordId);
      if (!meta || meta.versionKind === "none") {
        keep.add(item.keyword.keywordId);
      }
    }

    const bestVersioned = versioned[0];
    if (bestVersioned) keep.add(bestVersioned.keyword.keywordId);
  }

  return items.filter((item) => keep.has(item.keyword.keywordId));
}

export function calculateStabilityDelta(
  item: {
    keyword: NormalizedKeyword;
    score: {
      recency: number;
      velocity: number;
      engagement: number;
      authority: number;
    };
    isNew: boolean;
  },
  history?: RankingHistoryStats
): number {
  let delta = 0;

  const strongBreakout =
    item.score.engagement >= 0.45 ||
    item.score.authority >= 0.84 ||
    item.score.velocity >= 0.45 ||
    item.keyword.candidates.domains.size >= 3;

  // Phase 2-A §4.2.3 (PRD 2026-04-23 · audit-B#L460-463): stability delta 계수 축소.
  // 사유: 기득권 편향(echo chamber) 완화 + 신규 진입 장벽 약화.
  if (item.isNew) {
    delta += strongBreakout ? 0.03 : -0.03;
  } else if ((history?.previousRank ?? 999) <= 10) {
    delta += 0.01;
  }

  const appearances = history?.appearances ?? 0;
  if (appearances >= 8 && appearances < 12) {
    // 2~3일 연속 등장 (cron 4x/day 기준): velocity가 높으면 이슈 지속(Google I/O 타입), 낮으면 약한 유지
    if (item.score.velocity >= 0.35) {
      delta += 0.015;
    } else {
      delta += 0.005;
    }
  } else if (appearances >= 12) {
    // 3일 이상 등장 (cron 4x/day 기준): velocity 낮으면 상시 검색어(evergreen) 판정 → 패널티
    if (item.score.velocity < 0.35) {
      delta -= 0.08;
    } else {
      // velocity 높으면 여전히 실제 이슈 → 약한 유지
      delta += 0.005;
    }
  }

  const isStale =
    !item.isNew &&
    item.score.recency < 0.25 &&
    item.score.velocity < 0.08 &&
    item.score.engagement < 0.2;

  if (isStale) delta -= 0.02;

  return parseFloat(delta.toFixed(4));
}

// 네이버 데이터랩 검색 관심도가 랭킹에 개입할 수 있는 최대 폭.
// 기존 policy/stability delta(±0.02~0.08)와 같은 자릿수로 맞춰, "원래 시스템은
// 그대로 두고 보정만 얹는다"는 설계 의도를 계수 자체로 강제한다.
export const SEARCH_INTEREST_MAX_DELTA = 0.05;

/**
 * 검색 관심도(0~1) 기반 후처리 보정치.
 *
 * 데이터가 없으면(undefined/null/NaN) 0 — 관심도를 못 구한 키워드를 감점하면
 * 데이터랩 장애가 곧 랭킹 왜곡이 되므로, "신호 없음"은 반드시 중립이어야 한다.
 * 값이 있으면 관심도에 비례해 최대 +0.05까지 가산하며, 감점은 하지 않는다.
 */
export function calculateSearchInterestDelta(
  interestRatio: number | null | undefined
): number {
  if (interestRatio == null || !Number.isFinite(interestRatio)) return 0;

  const clamped = Math.min(Math.max(interestRatio, 0), 1);
  return parseFloat((clamped * SEARCH_INTEREST_MAX_DELTA).toFixed(4));
}

/**
 * 이미 스코어링·정렬이 끝난 후보 목록에 검색 관심도 보정을 얹고 다시 정렬한다.
 *
 * `interestByKeyword`의 키는 keywordId가 아니라 데이터랩에 실제로 보낸 키워드
 * 표면형(`item.keyword.keyword`)이다. 관심도를 못 구한 키워드는 델타 0이므로,
 * 조회가 통째로 실패해 빈 맵이 들어와도 기존 순서가 그대로 보존된다.
 */
export function applySearchInterestDeltas<
  T extends {
    keyword: NormalizedKeyword;
    score: { internal: number; total: number };
  },
>(
  items: T[],
  interestByKeyword: Map<string, number>,
  deltaByKeywordId: Map<string, number>
): T[] {
  return items
    .map((item) => {
      const delta = calculateSearchInterestDelta(
        interestByKeyword.get(item.keyword.keyword)
      );
      deltaByKeywordId.set(item.keyword.keywordId, delta);
      return applyInternalDelta(item, delta);
    })
    .sort((a, b) => b.score.total - a.score.total);
}
