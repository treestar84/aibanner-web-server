import { z } from "zod";

// The operator export is an allow-list. Never copy a raw run_report into
// files shared with the chart, even when older or future report shapes differ.
const count = z.number().int().nonnegative();
const countFields = <T extends string>(...keys: T[]) =>
  z.object(Object.fromEntries(keys.map(key => [key, count])) as Record<T, typeof count>);

const models = countFields("requests", "failures", "rateLimited");
const credits = countFields("exaReserved", "exaDenied").extend({
  tavily: z.array(countFields("ordinal", "attempts", "successes")).max(20),
});
const collection = countFields("attempts", "retried", "first503", "retryHttpOk", "recovered",
  "retryDeferred", "retryDelayMs", "timedOut", "neverStarted", "emptyFeed", "noRecent",
  "fullPages", "possibleTruncation").extend({ windowExceeded: count.optional() });
const pairs = countFields("checked", "shared", "sameSet", "protected", "incomplete",
  "conflicts", "candidates", "fragmentCollisions").extend({ status: z.literal("ok") });
const summary = z.object({
  durationMs: count.nullish(), triggerLagSec: count.nullish(), reusedCount: count.nullish(),
  modelUsage: models.nullish().catch(null), searchHealth: credits.nullish().catch(null),
  collectionActivity: z.object({
    youtube: collection.nullish().catch(null), github_releases: collection.nullish().catch(null),
  }).nullish().catch(null),
  publicationReview: z.object({
    version: z.literal(1),
    beforeSearch: pairs.nullish().catch(null), afterSelection: pairs.nullish().catch(null),
  }).nullish().catch(null),
});

export function publicationMetrics(value: unknown) {
  const result = summary.safeParse(value);
  if (!result.success) return null;
  const data = result.data;
  const yt = data.collectionActivity?.youtube;
  return { ...data, recoveredFraction: yt?.retried && yt.recovered <= yt.retried
    ? yt.recovered / yt.retried : null };
}
