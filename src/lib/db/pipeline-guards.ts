import { sql } from "./client";
import type { PipelineMode } from "../pipeline/mode";
import { EXA_SEARCHES_PER_MONTH } from "../pipeline/search_budget";

/** UTC 월의 마지막 날짜에 사용량을 누적한다. 기존 일 단위 보관 정리에서 월중 삭제되지 않는다. */
export async function reserveExaSearch(): Promise<boolean> {
  const rows = await sql`
    INSERT INTO resource_budget(bucket, day, used)
    VALUES ('snapshot:exa', (date_trunc('month', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 month - 1 day')::date, 1)
    ON CONFLICT (bucket, day) DO UPDATE SET used = resource_budget.used + 1
    WHERE resource_budget.used < ${EXA_SEARCHES_PER_MONTH}
    RETURNING used`;
  return rows.length === 1;
}

// 키 값, 접두사, 해시는 저장하지 않는다. 키 순서를 바꿀 때는 일시 정지 기간을 고려한다.
export async function pausedSearchKeys(): Promise<Set<number>> {
  const rows = await sql`SELECT key FROM resource_lease
    WHERE key LIKE 'search:tavily:%' AND expires_at > NOW()`;
  return new Set(rows.map(row => Number(row.key.slice("search:tavily:".length))));
}

export async function pauseSearchKey(ordinal: number, until: Date): Promise<void> {
  await sql`INSERT INTO resource_lease(key, owner, expires_at)
    VALUES (${`search:tavily:${ordinal}`}, 'snapshot', ${until.toISOString()})
    ON CONFLICT (key) DO UPDATE SET expires_at=GREATEST(resource_lease.expires_at, EXCLUDED.expires_at)`;
}

export interface RunSlot {
  mode: PipelineMode;
  slot: Date;
  scheduled: Date | null;
  triggerId: string | null;
}

/** 실행 ID와 실제 발행 구간을 함께 잠근다. 전송 후 타임아웃이 나도 같은 요청에 비용을 다시 쓰지 않는다. */
export async function claimRun(run: RunSlot): Promise<"claimed" | "published" | "running" | "failed"> {
  const slot = run.slot.toISOString();
  const inserted = await sql`INSERT INTO snapshot_runs(mode,slot_utc,scheduled_utc,trigger_id)
    VALUES (${run.mode}, ${slot}, ${run.scheduled?.toISOString() ?? null}, ${run.triggerId})
    ON CONFLICT DO NOTHING RETURNING status`;
  if (inserted.length) return "claimed";
  const existing = await sql`SELECT status FROM snapshot_runs
    WHERE (mode=${run.mode} AND slot_utc=${slot}) OR trigger_id=${run.triggerId}
    ORDER BY started_at DESC LIMIT 1`;
  return existing[0]?.status ?? "failed";
}

export async function finishRun(run: RunSlot, snapshotId: string | null) {
  await sql`UPDATE snapshot_runs SET finished_at=NOW(), snapshot_id=${snapshotId},
    status=${snapshotId ? "published" : "failed"}
    WHERE mode=${run.mode} AND slot_utc=${run.slot.toISOString()} AND status='running'
      AND trigger_id IS NOT DISTINCT FROM ${run.triggerId}`;
}

// Only the publication owner can attach aggregate counters. Retries and late
// requests cannot replace a report or attach it to a different snapshot.
export async function recordPublicationReport(run: RunSlot, snapshotId: string, report: object) {
  const rows = await sql`UPDATE snapshot_runs SET run_report=${JSON.stringify(report)}::jsonb
    WHERE mode=${run.mode} AND slot_utc=${run.slot.toISOString()} AND status='published'
      AND snapshot_id=${snapshotId} AND trigger_id IS NOT DISTINCT FROM ${run.triggerId}
      AND run_report IS NULL RETURNING snapshot_id`;
  if (!rows.length) throw new Error("No matching publication to report");
}
