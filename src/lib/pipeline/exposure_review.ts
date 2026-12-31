import type { Keyword, Snapshot } from "../db/queries";
import { knownPublicationTime } from "./source_publication_time";
import { storyUrl } from "./story_identity";
import { isPlaceholderSummary } from "./summary_reuse";
import { parseTopicIdentity } from "./topic_identity";

type Top = Pick<Keyword, "keyword_id" | "keyword" | "rank" | "summary_short" | "summary_short_en" |
  "top_source_url" | "top_source_title" | "top_source_title_ko">;
type Prior = Top & Pick<Keyword, "snapshot_id">;
type Link = { url: string };
type Current = { keyword: Top; sources: readonly Link[] };
export type History = {
  snapshots: readonly Pick<Snapshot, "snapshot_id" | "updated_at_utc">[];
  top: readonly (readonly Prior[])[];
  work: ReadonlyMap<string, {
    stored: { keyword: Pick<Prior, "snapshot_id" | "keyword_id">; originalSources: readonly Link[] } | null;
  }>;
};

function evidence(items: readonly Link[]) {
  const result = new Set<string>();
  for (const item of items) {
    const key = storyUrl(item.url);
    if (!key) return null;
    result.add(key);
  }
  return result.size ? result : null;
}

/** Compare only the closest earlier top-ten appearance, using already fetched
 * rows. A changed lead or unchanged copy does not establish a new release. */
export function reviewExposure(entries: readonly Current[], observed: Date, history: History) {
  const groups = {
    continued: [] as number[], leadChanged: [] as number[], evidenceChanged: [] as number[],
    copyChanged: [] as number[], noPrior: [] as number[], unavailable: [] as number[],
  };
  const at = new Map(history.snapshots.map(s => [
    s.snapshot_id, knownPublicationTime(s.updated_at_utc, observed),
  ]));
  const previous = new Map<string, { row: Prior; time: number }>();
  for (const row of history.top.flat()) {
    const instant = at.get(row.snapshot_id);
    if (!instant || row.rank > 10) continue;
    const time = Date.parse(instant);
    if (time >= +observed || +observed - time > 86_400_000) continue;
    if ((previous.get(row.keyword_id)?.time ?? -Infinity) < time) {
      previous.set(row.keyword_id, { time, row });
    }
  }
  const classify = ({ keyword: k, sources }: Current): keyof typeof groups => {
    const prior = previous.get(k.keyword_id)?.row;
    if (!prior) return "noPrior";
    if (parseTopicIdentity(prior.keyword).key !== parseTopicIdentity(k.keyword).key ||
        [k, prior].some(p => !p.summary_short.trim() || !p.summary_short_en.trim() || isPlaceholderSummary(p))) {
      return "unavailable";
    }
    if (k.summary_short !== prior.summary_short || k.summary_short_en !== prior.summary_short_en) {
      return "copyChanged";
    }
    const lead = storyUrl(k.top_source_url ?? "");
    const was = storyUrl(prior.top_source_url ?? "");
    if (!lead || !was) return "unavailable";
    if (lead !== was) return "leadChanged";
    const stored = history.work.get(k.keyword_id)?.stored;
    if (!stored || stored.keyword.snapshot_id !== prior.snapshot_id ||
        stored.keyword.keyword_id !== prior.keyword_id) return "unavailable";
    const before = evidence(stored.originalSources);
    const after = evidence(sources);
    if (!before?.has(was) || !after?.has(lead)) return "unavailable";
    return before.size === after.size && [...before].every(k => after.has(k)) ? "continued" : "evidenceChanged";
  };
  for (const row of entries) {
    if (row.keyword.rank <= 10) groups[classify(row)].push(row.keyword.rank);
  }
  return groups;
}
