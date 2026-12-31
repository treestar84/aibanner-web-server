import { releaseMarkers as versions, storyUrl } from "./story_identity";
import type { Keyword, Source } from "../db/queries";
import { buildEvidenceNames, classifyEvidence, prepareArticle } from "./evidence_match";
import { quantities } from "./numeric_review";
import { isTrackedRelease } from "./github_releases_source";
import { isAllowedEvidence } from "./keyword_boost_policy";
import { summaryRepresentative } from "./representative_evidence";
import { classifySourceCategory } from "./source_category";
import { knownPublicationTime } from "./source_publication_time";
import { evaluateSourceQuality } from "./source_quality";

type Link = Pick<Source, "title" | "url" | "snippet" | "domain" | "provider" | "published_at_utc" | "type">;
export type ReviewEntry = {
  keyword: Pick<Keyword, "keyword" | "rank" | "top_source_url" | "summary_short" | "summary_short_en">;
  sources: readonly Link[];
};

const day = 86_400_000;

// provider_changelogs_source assigns a time for the collection window. Only
// the calendar day is supplied, so do not use that clock for a 24-hour claim.
const dayOnly = (s: Link) => s.provider === "origin" &&
  /^https:\/\/(?:platform\.claude\.com\/docs\/en\/release-notes\/overview|ai\.google\.dev\/gemini-api\/docs\/changelog)(?:[?#]|$)/i.test(s.url);
const clean = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

// "origin" is a transport label. A launch directory or discussion cannot
// supersede a publisher's documentation solely because it has a timestamp.
function directRecord(link: Link) {
  const url = new URL(link.url);
  const host = url.hostname.replace(/^www\./, "");
  if (host !== link.domain.toLowerCase().replace(/^www\./, "")) return false;
  if (host === "github.com") return isTrackedRelease(url);
  const record = host + url.pathname;
  return /^(?:openai\.com\/index|deepmind\.google\/blog|blog\.google\/technology\/ai|cursor\.com\/changelog|forum\.cursor\.com\/t|community\.openai\.com\/t)\/[^/]/.test(record);
}

function conflictingRecords(a: string, b: string) {
  const left = new URL(a), right = new URL(b);
  if (left.hostname !== right.hostname) return false;
  if (left.pathname === right.pathname && left.hash !== right.hash) return true;
  if (/^(?:www\.)?github\.com$/.test(left.hostname) &&
      [left, right].some(u => u.pathname.includes("/releases/tag/"))) {
    return left.pathname !== right.pathname;
  }
  return left.hostname === "arxiv.org" && left.pathname !== right.pathname;
}

function agrees(a: string, b: string) {
  const av = versions(a), bv = versions(b);
  return av.length === bv.length && av.every((v, i) => v === bv[i]);
}

function eligible(entry: ReviewEntry, lead: Link, recent: readonly Link[]) {
  const k = entry.keyword;
  const names = buildEvidenceNames(k.keyword, []);
  const supportsTitle = (s: Link) => classifyEvidence(names, prepareArticle({
    title: s.title, summary: "",
  })) === "title";
  const current = storyUrl(lead.url);
  if (!lead.title || !current || !isAllowedEvidence(lead) || !supportsTitle(lead) ||
      !k.summary_short.trim() || !k.summary_short_en.trim()) return [];
  const copy = { summaryKo: k.summary_short, summaryEn: k.summary_short_en };
  const summaryVersions = versions(copy.summaryKo + " " + copy.summaryEn);
  const category = classifySourceCategory(lead);
  const candidates = recent.filter(s => {
    const key = storyUrl(s.url);
    if (!key || key === current || conflictingRecords(current, key) ||
        !s.url.startsWith("https://") || !isAllowedEvidence(s) ||
        classifySourceCategory(s) !== category || !supportsTitle(s) || !agrees(lead.title, s.title)) return false;
    const ids = versions(s.title);
    if (summaryVersions.length && !summaryVersions.every(v => ids.includes(v))) return false;
    const quality = evaluateSourceQuality({ ...s, keyword: k.keyword, category });
    if (!quality.passesThreshold || quality.reasons.includes("suspicious_domain")) return false;
    // A product alone can appear in unrelated articles. Require matching headline
    // detail or the existing high-margin summary evidence rule.
    const headline = clean(s.title);
    if (headline === clean(lead.title)) {
      return headline !== clean(k.keyword) &&
        [copy.summaryKo, copy.summaryEn].some(text => clean(text).includes(headline));
    }
    return summaryRepresentative([lead, s], k.keyword, copy, lead) === s;
  });
  return [...new Map(candidates.map(s => [storyUrl(s.url), s])).values()];
}

/** Shadow comparison only. Never substitute sources, infer dates or emit the article text. */
export function reviewLeads(entries: readonly ReviewEntry[], observed: Date) {
  const stats = { checked: 0, dayOnly: 0, missingDate: 0, withRecentOrigin: 0, ambiguous: 0,
    candidateRanks: [] as number[], indirectRanks: [] as number[], unavailable: 0, dateClaimRanks: [] as number[], numericClaimRanks: [] as number[] };
  for (const entry of entries) {
    const { keyword, sources } = entry;
    if (!keyword.top_source_url) continue;
    stats.checked++;
    const lead = sources.find(s => s.url === keyword.top_source_url);
    if (!lead) { stats.unavailable++; continue; }
    if (knownPublicationTime(lead.published_at_utc, observed)) {
      if (dayOnly(lead)) stats.dayOnly++;
      continue;
    }
    stats.missingDate++;
    const copy = keyword.summary_short + " " + keyword.summary_short_en;
    const relativeDate = /오늘|금일|방금|이번 주|\b(?:today|just now|this week)\b/i.test(copy);
    const quantified = quantities(copy).size > 0;
    if (relativeDate) stats.dateClaimRanks.push(keyword.rank);
    if (quantified) stats.numericClaimRanks.push(keyword.rank);
    const recent = sources.filter(s => {
      if (s.provider !== "origin" || dayOnly(s)) return false;
      const published = knownPublicationTime(s.published_at_utc, observed);
      return published && observed.getTime() - Date.parse(published) <= day;
    });
    if (!recent.length) continue;
    stats.withRecentOrigin++;
    const candidates = eligible(entry, lead, recent);
    if (candidates.length > 1) stats.ambiguous++;
    if (candidates.length === 1) {
      const alternative = candidates[0];
      const direct = directRecord(alternative) && (!directRecord(lead) ||
        new URL(alternative.url).hostname === new URL(lead.url).hostname);
      // A relative date or a price/performance claim needs human verification
      // of its unit, time zone and conditions. Never promote on text overlap.
      if (!direct) stats.indirectRanks.push(keyword.rank);
      else if (!relativeDate && !quantified) stats.candidateRanks.push(keyword.rank);
    }
  }
  return stats;
}
