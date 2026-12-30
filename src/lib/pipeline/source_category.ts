import { projectInLead, summaryRepresentative, type SummaryEvidence } from "./representative_evidence";
import { evaluateSourceQuality } from "@/lib/pipeline/source_quality";

export type PrimaryType = "news" | "social" | "data";

type SourceLike = {
  type?: string | null;
  domain?: string | null;
  url?: string | null;
  title?: string | null;
  snippet?: string | null;
  provider?: string | null;
};

const SOCIAL_DOMAINS = new Set([
  "x.com",
  "twitter.com",
  "t.co",
  "tweetdeck.twitter.com",
  "mobile.twitter.com",
  "linkedin.com",
  "lnkd.in",
  "threads.net",
  "reddit.com",
  "redd.it",
  "old.reddit.com",
  "news.ycombinator.com",
  "hn.algolia.com",
  "dev.to",
  "clien.net",
  "facebook.com",
  "fb.com",
  "instagram.com",
  "instagr.am",
  "tiktok.com",
  "vm.tiktok.com",
  "news.hada.io",
  "geeksforgeeks.org",
  "geeks.kr",
  "geeks.co.kr",
  "mastodon.social",
  "velog.io",
  "hashnode.com",
  "discord.com",
  "discord.gg",
  "blog.naver.com",
  "cafe.naver.com",
  "m.blog.naver.com",
  "m.cafe.naver.com",
  "tistory.com",
  "brunch.co.kr",
]);

const DATA_DOMAINS = new Set([
  "youtube.com",
  "youtu.be",
  "m.youtube.com",
  "vimeo.com",
  "dailymotion.com",
  "twitch.tv",
  "loom.com",
  "docs.google.com",
  "drive.google.com",
  "colab.research.google.com",
  "slideshare.net",
  "speakerdeck.com",
  "figshare.com",
  "zenodo.org",
  "kaggle.com",
  "huggingface.co",
  "osf.io",
  "dropbox.com",
  "onedrive.live.com",
  "unsplash.com",
  "images.unsplash.com",
  "pexels.com",
  "pixabay.com",
  "imgur.com",
  "flickr.com",
  "giphy.com",
  "tenor.com",
  "media.githubusercontent.com",
  "raw.githubusercontent.com",
  "arxiv.org",
  "openreview.net",
  "aclanthology.org",
  "dblp.org",
  "ieeexplore.ieee.org",
  "springer.com",
  "link.springer.com",
  "sciencedirect.com",
  "dl.acm.org",
  "semanticscholar.org",
  "researchgate.net",
  "paperswithcode.com",
  "doi.org",
  "biorxiv.org",
  "medrxiv.org",
  "jmlr.org",
  "nature.com",
  "science.org",
]);

const ACADEMIC_HINT_RE =
  /(arxiv|openreview|aclanthology|semanticscholar|researchgate|paperswithcode|preprint|doi\.org|whitepaper|technical\s*report|benchmark|leaderboard|supplementary)/i;
const YOUTUBE_HINT_RE = /(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|loom\.com)/i;
const GOOGLE_DOCS_HINT_RE =
  /(docs\.google\.com|drive\.google\.com|colab\.research\.google\.com|slideshare\.net|speakerdeck\.com|notion\.(so|site))/i;
const IMAGE_OR_VIDEO_HINT_RE =
  /\.(png|jpe?g|gif|webp|bmp|svg|tiff|avif|mp4|mov|avi|mkv|webm|flv|m3u8)(?:$|[?#])/i;
const DATA_FILE_HINT_RE =
  /\.(pdf|csv|tsv|json|jsonl|xml|yaml|yml|parquet|xls|xlsx|doc|docx|ppt|pptx|zip|tar|gz|7z)(?:$|[?#])/i;
const FILETYPE_HINT_RE = /(filetype=pdf|format=pdf|download=1|output=1)/i;

function normalizeHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/:\d+$/, "")
    .replace(/\/+$/, "");
}

function hostFromUrl(url?: string | null): string {
  if (!url) return "";
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return "";
  }
}

function getHost(source: SourceLike): string {
  const fromDomain = normalizeHost(source.domain ?? "");
  if (fromDomain) return fromDomain;
  return hostFromUrl(source.url);
}

function hasDomain(host: string, domainSet: Set<string>): boolean {
  if (!host) return false;
  for (const domain of domainSet) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export function classifySourceCategory(source: SourceLike): PrimaryType {
  const type = (source.type ?? "").toLowerCase();
  const host = getHost(source);
  const url = (source.url ?? "").toLowerCase();
  const title = (source.title ?? "").toLowerCase();

  if (type === "social") return "social";
  if (type === "data") return "data";
  if (type === "video" || type === "image") return "data";
  if (hasDomain(host, SOCIAL_DOMAINS)) return "social";

  if (hasDomain(host, DATA_DOMAINS)) return "data";
  if (YOUTUBE_HINT_RE.test(url)) return "data";
  if (GOOGLE_DOCS_HINT_RE.test(url)) return "data";
  if (IMAGE_OR_VIDEO_HINT_RE.test(url)) return "data";
  if (DATA_FILE_HINT_RE.test(url)) return "data";
  if (FILETYPE_HINT_RE.test(url)) return "data";
  if (ACADEMIC_HINT_RE.test(url) || ACADEMIC_HINT_RE.test(title)) return "data";

  return "news";
}

export function determinePrimaryType(sources: SourceLike[]): PrimaryType {
  if (sources.length === 0) return "news";

  const scores: Record<PrimaryType, number> = {
    news: 0,
    social: 0,
    data: 0,
  };

  for (let i = 0; i < sources.length; i++) {
    const category = classifySourceCategory(sources[i]);
    scores[category] += 1;
  }

  const firstCategory = classifySourceCategory(sources[0]);
  const tieOrder = buildTieOrder(firstCategory);

  let best = pickBestCategory(scores, tieOrder, ["news", "social", "data"]);

  // Social is useful as an early signal, but it should not become the
  // representative trust source when news/data evidence is also available.
  // Keep social primary only for all-social source sets.
  if (best === "social" && (scores.news > 0 || scores.data > 0)) {
    best = pickBestCategory(scores, tieOrder, ["news", "data"]);
  }

  return best;
}

function buildTieOrder(firstCategory: PrimaryType): Record<PrimaryType, number> {
  return {
    [firstCategory]: 0,
    social: firstCategory === "social" ? 0 : 1,
    data: firstCategory === "data" ? 0 : 2,
    news: firstCategory === "news" ? 0 : 3,
  };
}

function pickBestCategory(
  scores: Record<PrimaryType, number>,
  tieOrder: Record<PrimaryType, number>,
  categories: PrimaryType[]
): PrimaryType {
  let best = categories[0] ?? "news";

  for (const category of categories) {
    if (scores[category] > scores[best]) {
      best = category;
      continue;
    }
    if (scores[category] === scores[best] && tieOrder[category] < tieOrder[best]) {
      best = category;
    }
  }

  return best;
}

export function pickPrimarySource<T extends SourceLike>(
  sources: T[],
  primaryType: PrimaryType,
  keyword?: string
): T | undefined {
  const candidates = sources.filter((source) => classifySourceCategory(source) === primaryType);
  const scopedSources = candidates.length > 0 ? candidates : sources;
  if (!keyword) {
    return scopedSources[0];
  }
  return pickHighestQualitySource(scopedSources, keyword) ?? scopedSources[0];
}

/** 신규 발행과 재사용 모두 실제로 선택한 기사 유형을 저장한다. */
export function resolveSnapshotSource<T extends SourceLike>(sources: T[], keyword: string, copy?: SummaryEvidence) {
  const preferredType = determinePrimaryType(sources);
  let topSource: T | undefined;
  if (copy?.summaryKo || copy?.summaryEn) {
    const eligible = sources.filter(source => {
      if (!source.title?.trim() || !/^https?:\/\//i.test(source.url ?? "")) return false;
      if (preferredType !== "social" && classifySourceCategory(source) === "social") return false;
      const quality = evaluateSourceQuality({
        keyword, title: source.title, snippet: source.snippet ?? "", url: source.url ?? "",
        domain: source.domain ?? null, provider: source.provider, category: classifySourceCategory(source),
      });
      return !quality.reasons.includes("suspicious_domain") &&
        (!quality.reasons.includes("missing_anchor") || projectInLead(source, copy));
    });
    const baseline = pickPrimarySource(eligible, preferredType, keyword);
    topSource = summaryRepresentative(eligible, keyword, copy, baseline);
  } else {
    topSource = pickPrimarySource(sources, preferredType, keyword);
  }
  return {
    primaryType: topSource ? classifySourceCategory(topSource) : preferredType,
    topSource,
  };
}

function pickHighestQualitySource<T extends SourceLike>(
  sources: readonly T[],
  keyword: string
): T | undefined {
  let bestSource: T | undefined;
  let bestScore = -1;
  for (const source of sources) {
    const quality = evaluateSourceQuality({
      keyword,
      title: source.title ?? "",
      snippet: source.snippet ?? "",
      url: source.url ?? "",
      domain: source.domain ?? null,
      provider: source.provider,
      category: classifySourceCategory(source),
    });
    if (quality.relevanceScore > bestScore) {
      bestSource = source;
      bestScore = quality.relevanceScore;
    }
  }
  return bestSource;
}

export function normalizePrimaryType(
  storedType: string | null | undefined,
  sourceHint?: SourceLike
): PrimaryType {
  const normalized = (storedType ?? "").toLowerCase().trim();

  if (normalized === "social" || normalized === "data") return normalized;
  if (sourceHint) {
    return classifySourceCategory({
      ...sourceHint,
      type: normalized || sourceHint.type,
    });
  }
  if (normalized === "video" || normalized === "image") return "data";
  return "news";
}
