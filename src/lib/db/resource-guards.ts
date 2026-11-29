import { sql } from "./client";
import { randomUUID } from "node:crypto";

export function configuredLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || !/^\d+$/.test(raw)) return fallback;
  return Math.min(Number(raw), 100000);
}

// The conflict update serializes concurrent instances. Reservations are not refunded
// on provider failure: failed requests can still incur provider charges.
export async function reserveBudget(
  bucket: string,
  limit: number,
): Promise<boolean> {
  if (limit <= 0) return false;
  const rows = await sql`
    INSERT INTO resource_budget (bucket, day, used)
    VALUES (${bucket}, (NOW() AT TIME ZONE 'UTC')::date, 1)
    ON CONFLICT (bucket, day) DO UPDATE SET used = resource_budget.used + 1
    WHERE resource_budget.used < ${limit}
    RETURNING used`;
  return rows.length === 1;
}

export async function acquireLease(
  key: string,
  seconds: number,
): Promise<string | null> {
  const owner = randomUUID();
  const rows = await sql`
    INSERT INTO resource_lease (key, owner, expires_at)
    VALUES (${key}, ${owner}, NOW() + ${seconds} * INTERVAL '1 second')
    ON CONFLICT (key) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
    WHERE resource_lease.expires_at <= NOW()
    RETURNING owner`;
  return rows.length ? owner : null;
}
export async function releaseLease(key: string, owner: string): Promise<void> {
  await sql`DELETE FROM resource_lease WHERE key = ${key} AND owner = ${owner}`;
}
export async function pruneResourceGuards(): Promise<void> {
  await sql.transaction([
    sql`DELETE FROM resource_budget WHERE day < CURRENT_DATE - 7`,
    sql`DELETE FROM search_result_cache WHERE refreshed_at < NOW() - INTERVAL '2 days'`,
    sql`DELETE FROM resource_lease WHERE expires_at < NOW() - INTERVAL '1 day'`,
  ]);
}
