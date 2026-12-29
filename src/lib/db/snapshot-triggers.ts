import { sql } from "./client";
import type { RunSlot } from "./pipeline-guards";

// A workflow retry keeps its original arrival and cannot claim the next slot.
export async function recordTrigger(run: RunSlot, arrived: Date) {
  if (!run.triggerId) return true;
  const rows = await sql`INSERT INTO snapshot_triggers(trigger_id, mode, scheduled_utc, arrived_at, slot_utc)
    VALUES (${run.triggerId}, ${run.mode}, ${run.scheduled?.toISOString() ?? null},
            ${arrived.toISOString()}, ${run.slot.toISOString()})
    ON CONFLICT DO NOTHING RETURNING trigger_id`;
  return rows.length === 1;
}

export async function linkExisting(run: RunSlot, snapshotId: string) {
  if (!run.triggerId) return;
  await sql`UPDATE snapshot_triggers SET current_snapshot_id=${snapshotId}
    WHERE trigger_id=${run.triggerId} AND mode=${run.mode} AND current_snapshot_id IS NULL`;
}

interface Observation {
  triggerId: string;
  scheduledUtc: Date | null;
  arrivedAt: Date;
  slotUtc: Date;
  state: "waiting" | "running" | "published" | "failed";
  merged: boolean;
  snapshotId: string | null;
  publishedAt: Date | null;
  totalCount: number;
  candidateCount: number;
  matchedCount: number;
}

export async function triggerStatus(triggerId: string) {
  const [row] = await sql`
    WITH observed AS (
      SELECT t.trigger_id, t.scheduled_utc, t.arrived_at, t.slot_utc,
        COALESCE(t.current_snapshot_id, r.snapshot_id) AS snapshot_id,
        CASE WHEN t.current_snapshot_id IS NOT NULL THEN 'published'
             ELSE COALESCE(r.status, 'waiting') END AS state,
        (t.current_snapshot_id IS NOT NULL OR r.trigger_id IS DISTINCT FROM t.trigger_id
          AND r.slot_utc IS NOT NULL) AS merged
      FROM snapshot_triggers t LEFT JOIN snapshot_runs r
        ON r.mode=t.mode AND r.slot_utc=t.slot_utc
      WHERE t.trigger_id=${triggerId}
    )
    SELECT o.trigger_id AS "triggerId", o.scheduled_utc AS "scheduledUtc",
      o.arrived_at AS "arrivedAt", o.slot_utc AS "slotUtc", o.state, o.merged,
      s.snapshot_id AS "snapshotId", s.updated_at_utc AS "publishedAt",
      (SELECT count(*)::int FROM keywords WHERE snapshot_id=s.snapshot_id) AS "totalCount",
      (SELECT count(*)::int FROM snapshot_candidates WHERE snapshot_id=s.snapshot_id) AS "candidateCount",
      (SELECT count(*)::int FROM keywords k JOIN snapshot_candidates c ON
        k.snapshot_id=c.snapshot_id AND k.keyword_id=c.keyword_normalized
        WHERE k.snapshot_id=s.snapshot_id) AS "matchedCount"
    FROM observed o LEFT JOIN snapshots s ON s.snapshot_id=o.snapshot_id
      AND COALESCE(to_jsonb(s)->>'publication_status','completed')='completed'` as Observation[];
  if (!row) return null;
  const ok = row.state === "published" && !!row.snapshotId && row.totalCount > 0 &&
    row.totalCount === row.candidateCount && row.totalCount === row.matchedCount;
  return { ...row, ok };
}
