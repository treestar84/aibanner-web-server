import { publishedSubject, reviewStories } from "./story_review";
import { reviewNumbers } from "./numeric_review";
import { reviewLeads } from "./lead_review";
import { reviewExposure, type History } from "./exposure_review";
import type { SnapshotEntry } from "../db/queries";

// Each observation is expendable. A malformed row must never invalidate a
// publication or add raw article data / exception text to a persisted report.
export function observe<T>(read: () => T) {
  if (process.env.PUBLICATION_REVIEW_DISABLED === "1") return { status: "disabled" as const };
  try {
    return { status: "ok" as const, ...read() };
  } catch {
    return { status: "unavailable" as const };
  }
}

export function reviewPublication(
  details: readonly SnapshotEntry[], now: Date,
  beforeSearch: ReturnType<typeof observe<ReturnType<typeof reviewStories>>>,
  protectedRanks: ReadonlySet<number>, history: History,
) {
  return {
    version: 1,
    leads: observe(() => reviewLeads(details, now)),
    numbers: observe(() => reviewNumbers(details)),
    exposure: observe(() => reviewExposure(details, now, history)),
    beforeSearch,
    afterSelection: observe(() => reviewStories(details.map(row => publishedSubject(row, protectedRanks)))),
  };
}
