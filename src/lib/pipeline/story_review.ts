import { buildEvidenceNames, classifyEvidence, prepareArticle } from "./evidence_match";
import { normalizeUrlKey } from "./event_context";
import { isAllowedEvidence, isKeywordBoostOnly } from "./keyword_boost_policy";
import type { ReviewEntry } from "./lead_review";
import type { RssItem } from "./rss";
import { releaseMarkers, storyUrl } from "./story_identity";
import { compareTopicNames } from "./topic_identity";

type Evidence = { title: string; url: string; domain: string };
export interface Subject {
  name: string;
  rank: number;
  protected: boolean;
  links: readonly Evidence[];
  incomplete?: boolean;
  lead?: string | null;
  summary?: string;
}

const MAX_LINKS = 32;
const MAX_PAIRS = 12;
const clean = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

/** Before search, include only existing keyword matches. Never widen the scoring input. */
export function matchedSubject(
  item: { rank: number; keyword: { keyword: string; candidates: { matchedItems: ReadonlySet<number> } } },
  items: readonly RssItem[], protectedRank: boolean,
): Subject {
  const links = [];
  let incomplete = false;
  for (const i of item.keyword.candidates.matchedItems) {
    const rss = items[i];
    if (!rss) { incomplete = true; continue; }
    if (isKeywordBoostOnly(rss)) continue;
    if (links.length >= MAX_LINKS) { incomplete = true; break; }
    links.push({ url: rss.link, title: rss.title, domain: rss.sourceDomain });
  }
  return { name: item.keyword.keyword, rank: item.rank, links, protected: protectedRank, incomplete };
}

export function publishedSubject(entry: ReviewEntry, protectedRanks: ReadonlySet<number>): Subject {
  return { name: entry.keyword.keyword, rank: entry.keyword.rank, links: entry.sources,
    protected: protectedRanks.has(entry.keyword.rank), lead: entry.keyword.top_source_url,
    summary: entry.keyword.summary_short };
}

// A project home has no immutable event identity. Only link it as a review
// hint when both articles name the same explicit build or patch release.
function projectRelease(subject: Subject) {
  const lead = subject.lead;
  if (!lead || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(lead)) return null;
  const source = subject.links.find(s => s.url === lead && isAllowedEvidence(s));
  if (!source?.title.trim()) return null;
  const flags = releaseMarkers(subject.summary ?? "");
  if (flags.some(v => /^(?:alpha|beta|rc|preview|canary|pre[- ]?release|시험판|베타)/.test(v))) return null;
  const markers = flags.filter(v =>
    /^b\d{4,}$|^\d+\.\d+\.\d+/.test(v));
  if (markers.length !== 1) return null;
  return [lead, clean(source.title), markers[0]];
}

function describe(subject: Subject) {
  const evidence = new Map<string, string>();
  const positions = new Map<string, string>();
  const collisions = new Set<string>();
  let incomplete = !!subject.incomplete || subject.links.length > MAX_LINKS;
  const names = buildEvidenceNames(subject.name, []);
  let titleMatch = false;
  for (const link of subject.links.slice(0, MAX_LINKS)) {
    const key = storyUrl(link.url);
    if (!key || !isAllowedEvidence(link) || !link.title.trim()) { incomplete = true; continue; }
    const title = clean(link.title);
    if (evidence.has(key) && evidence.get(key) !== title) incomplete = true;
    evidence.set(key, title);
    if (key.includes("#")) {
      const legacy = normalizeUrlKey(link.url);
      if (positions.has(legacy) && positions.get(legacy) !== key) collisions.add(legacy);
      positions.set(legacy, key);
    }
    if (!titleMatch) titleMatch = classifyEvidence(names, prepareArticle({ title, summary: "" })) === "title";
  }
  const lead = subject.lead && storyUrl(subject.lead);
  if (subject.lead !== undefined && (!lead || !evidence.has(lead))) incomplete = true;
  // Product Hunt supplies "product — tagline". A common launch across
  // different search phrases is a related-card hint only, never an alias.
  const headline = lead && evidence.get(lead);
  const product = headline && headline.includes(" — ") ? headline.split(" — ", 1)[0] : "";
  const launch = lead && /^https:\/\/(?:www\.)?producthunt\.com\/(?:posts|products)\//.test(lead) &&
    product.length >= 6 && clean(subject.summary ?? "").includes(product) ? product : null;
  return { ...subject, evidence, titleMatch, incomplete, lead, launch, project: projectRelease(subject),
    collisions: collisions.size,
    versions: releaseMarkers(subject.name).join("|") };
}

/** Counts direct pairs, never connected components. A shared reference is not a shared event. */
export function reviewStories(input: readonly Subject[]) {
  const rows = input.map(describe);
  const stats = {
    checked: rows.length, incomplete: rows.filter(r => r.incomplete || !r.evidence.size).length,
    fragmentCollisions: rows.reduce((n, r) => n + r.collisions, 0),
    shared: 0, sameSet: 0, sameSetExamples: [] as number[][], relatedLaunches: [] as number[][],
    relatedProjects: [] as number[][], protected: 0, conflicts: 0, candidates: 0, pairs: [] as number[][],
  };
  for (let i = 0; i < rows.length; i++) {
    const left = rows[i];
    for (const right of rows.slice(i + 1)) {
      if (left.project && right.project && !left.protected && !right.protected &&
          left.project.every((v, index) => v === right.project?.[index]) &&
          stats.relatedProjects.length < MAX_PAIRS) {
        stats.relatedProjects.push([left.rank, right.rank]);
      }
      const keys = [...left.evidence.keys()];
      if (!keys.some(k => right.evidence.has(k))) continue;
      stats.shared++;
      if (left.incomplete || right.incomplete || keys.length !== right.evidence.size ||
          !keys.every(k => right.evidence.has(k))) continue;
      stats.sameSet++;
      if (stats.sameSetExamples.length < MAX_PAIRS) stats.sameSetExamples.push([left.rank, right.rank]);
      if (left.protected || right.protected) { stats.protected++; continue; }
      if (left.launch && left.launch === right.launch && left.lead === right.lead &&
          keys.length === 1 && left.versions === right.versions &&
          left.evidence.get(keys[0]) === right.evidence.get(keys[0]) &&
          stats.relatedLaunches.length < MAX_PAIRS) {
        stats.relatedLaunches.push([left.rank, right.rank]);
      }
      if (left.lead !== right.lead || left.versions !== right.versions ||
          !left.titleMatch || !right.titleMatch ||
          !keys.every(k => left.evidence.get(k) === right.evidence.get(k)) ||
          compareTopicNames(left.name, right.name) !== "same") {
        stats.conflicts++;
        continue;
      }
      stats.candidates++;
      if (stats.pairs.length < MAX_PAIRS) stats.pairs.push([left.rank, right.rank]);
    }
  }
  return stats;
}
