import { buildEvidenceNames, classifyEvidence, prepareArticle } from "./evidence_match";

export interface SummaryEvidence {
  summaryKo: string;
  summaryEn: string;
  previousUrl?: string | null;
}

interface Candidate {
  url?: string | null;
  title?: string | null;
  provider?: string | null;
}

export function projectInLead(source: Candidate, copy: SummaryEvidence) {
  // A link in a search result or a lookalike hostname isn't a first-party project.
  if (source.provider !== "origin") return false;
  const match = /^https:\/\/github\.com\/([a-z0-9-]{2,39})\/([a-z0-9._-]{2,100})\/?$/i.exec(source.url ?? "");
  if (!match) return false;
  const [, owner, repo] = match.map(s => s.toLowerCase());
  const title = source.title?.toLowerCase() ?? "";
  if (!title.startsWith(owner + "/" + repo) || /[a-z0-9._-]/.test(title[owner.length + repo.length + 1] ?? "")) return false;
  return summaryLeads(copy).some(lead => {
    // Korean case particles may immediately follow an English identifier.
    const words: string[] = lead.match(/[a-z0-9]+(?:[._-][a-z0-9]+)*/g) ?? [];
    return words.includes(owner) && (owner === repo
      ? words.lastIndexOf(repo) > words.indexOf(owner)
      : words.includes(repo));
  });
}

function summaryLeads(copy: SummaryEvidence) {
  return [copy.summaryKo.slice(0, 150), copy.summaryEn.slice(0, 220)].map(s => s.normalize("NFKC").toLowerCase());
}

const boilerplate = new Set(
  "about after before from into just more most news open over release released source that their this tool using what when which will with".split(" ")
);

function terms(text: string) {
  return new Set((text.normalize("NFKC").toLowerCase().match(/[a-z]{4,}|[가-힣]{3,}/g) ?? [])
    .filter(t => !boilerplate.has(t)));
}

/** Resolve strong identity and event evidence before applying ordinary category preferences.
 * Never fabricate a link, inspect page contents or call another model. */
export function summaryRepresentative<T extends Candidate>(
  eligible: readonly T[], keyword: string, copy: SummaryEvidence, preferred?: T
): T | undefined {
  const leads = summaryLeads(copy);
  const projects = eligible.filter(s => projectInLead(s, copy));
  if (projects.length === 1) return projects[0];

  const prior = copy.previousUrl && eligible.find(s => s.url === copy.previousUrl);
  const baseline = prior || preferred;
  if (eligible.length < 2) return baseline;
  const summary = terms(leads.join(" "));
  for (const word of terms(keyword)) summary.delete(word);
  const names = buildEvidenceNames(keyword, []);
  const score = (s: T) => {
    const title = s.title || "";
    if (!title || classifyEvidence(names, prepareArticle({ title, summary: "" })) !== "title") return 0;
    return [...terms(title)].filter(w => summary.has(w)).length;
  };
  // A shared product name alone doesn't imply coverage of the same event.
  // Change an existing choice only on a clear lead, never on a tie.
  const ranked = eligible.map(source => ({ source, hits: score(source) })).sort((a, b) => b.hits - a.hits);
  const first = ranked[0];
  if (first.hits >= 3 && first.hits >= ranked[1].hits + 2 &&
      (first.source.provider === "origin" || baseline?.provider !== "origin")) return first.source;
  return baseline;
}
