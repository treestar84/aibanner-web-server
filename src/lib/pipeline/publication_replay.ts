import { reviewExposure, type History } from "./exposure_review";
import { reviewNumbers } from "./numeric_review";
import { reviewLeads, type ReviewEntry } from "./lead_review";
import { publishedSubject, reviewStories } from "./story_review";

type HistoricalEntry = ReviewEntry & {
  keyword: History["top"][number][number];
  protected: boolean;
};
export type Edition = {
  snapshot_id: string;
  updated_at_utc: string;
  entries: HistoricalEntry[];
};

/** Replays stored, published evidence only. The earlier, pre-search candidate
 * pool cannot be reconstructed. Never return source URLs or article text. */
export function replayEditions(editions: readonly Edition[]) {
  const seen = new Set<string>();
  const prior: Edition[] = [];
  return [...editions].sort((a, b) => Date.parse(a.updated_at_utc) - Date.parse(b.updated_at_utc))
    .map(edition => {
      const now = new Date(edition.updated_at_utc);
      const entries = edition.entries;
      if (!Number.isFinite(+now) || !entries.length || entries.length > 10 ||
          seen.has(edition.snapshot_id) || new Set(entries.map(e => e.keyword.rank)).size !== entries.length ||
          entries.some(e => e.keyword.snapshot_id !== edition.snapshot_id ||
            !Number.isInteger(e.keyword.rank) || e.keyword.rank < 1 || e.keyword.rank > 10)) {
        throw new Error("Inconsistent historical edition");
      }
      seen.add(edition.snapshot_id);
      const work = new Map();
      for (const earlier of prior) {
        for (const { keyword, sources } of earlier.entries) {
          work.set(keyword.keyword_id, { stored: { keyword, originalSources: sources } });
        }
      }
      const protectedRanks = new Set(entries.filter(row => row.protected).map(e => e.keyword.rank));
      const stats = {
        at: now.toISOString(),
        count: entries.length,
        sources: entries.reduce((sum, e) => sum + e.sources.length, 0),
        leads: reviewLeads(entries, now),
        numbers: reviewNumbers(entries),
        exposure: reviewExposure(entries, now, {
          work, snapshots: prior, top: prior.map(e => e.entries.map(r => r.keyword)),
        }),
        afterSelection: reviewStories(entries.map(e => publishedSubject(e, protectedRanks))),
      };
      prior.push(edition);
      if (prior.length > 16) prior.shift();
      return stats;
    });
}
