/** Explicit read-only operator command. Output contains only times, ranks and counts. */
import { neon } from "@neondatabase/serverless";
import { parse } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { publicationMetrics } from "../../src/lib/pipeline/publication_metrics";
import { replayEditions, type Edition } from "../../src/lib/pipeline/publication_replay";

function start(day: string): number {
  const timestamp = Date.parse(day + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0, 10) !== day) throw new Error("Invalid KST day");
  return timestamp - 9 * 3_600_000;
}

async function main() {
  const [flag, from, through, ...rest] = process.argv.slice(2);
  if (!["--read-db", "--reports"].includes(flag) || !from || !through || rest.length) throw new Error("Invalid arguments");
  const day = 86_400_000;
  const lower = start(from);
  const upper = start(through) + day;
  if (upper <= lower || upper - lower > 31 * day) throw new Error("Invalid range");
  const config = Object.assign({}, ...[".env", ".env.local"].filter(f => existsSync(f))
    .map(f => parse(readFileSync(f))), process.env);
  const sql = neon(config.DATABASE_URL ?? config.POSTGRES_URL);
  if (flag === "--reports") {
    const [runs] = await sql.transaction([
      sql`SELECT slot_utc, scheduled_utc, status, run_report
          FROM snapshot_runs WHERE mode='realtime'
            AND slot_utc >= ${new Date(lower).toISOString()}
            AND slot_utc < ${new Date(upper).toISOString()} ORDER BY slot_utc`,
    ], { readOnly: true });
    const slots = runs.map(r => ({
      at: new Date(r.slot_utc).toISOString(),
      scheduled: r.scheduled_utc ? new Date(r.scheduled_utc).toISOString() : null,
      state: ["running", "failed", "published"].includes(r.status) ? r.status : "unknown",
      report: publicationMetrics(r.run_report),
    }));
    console.log(JSON.stringify({ version: 1, from, through, slots }));
    return;
  }
  const [rows] = await sql.transaction([
    sql`SELECT p.snapshot_id, p.updated_at_utc,
          jsonb_agg(jsonb_build_object(
            'keyword', jsonb_build_object(
              'snapshot_id', k.snapshot_id, 'keyword_id', k.keyword_id,
              'keyword', k.keyword, 'rank', k.rank, 'top_source_url', k.top_source_url,
              'top_source_title', k.top_source_title, 'top_source_title_ko', k.top_source_title_ko,
              'summary_short', k.summary_short, 'summary_short_en', k.summary_short_en),
            'protected', (k.group_key IS NOT NULL OR COALESCE(c.is_manual, true)),
            'sources', COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'title', s.title, 'url', s.url, 'domain', s.domain, 'provider', s.provider,
              'published_at_utc', s.published_at_utc, 'snippet', s.snippet, 'type', s.type)
              ORDER BY s.id) FROM sources s
              WHERE s.snapshot_id = k.snapshot_id AND s.keyword_id = k.keyword_id), '[]'::jsonb)
          ) ORDER BY k.rank) AS entries
        FROM snapshots p JOIN keywords k ON k.snapshot_id = p.snapshot_id
        LEFT JOIN snapshot_candidates c ON c.snapshot_id=k.snapshot_id AND c.keyword_normalized=k.keyword_id
        WHERE p.pipeline_mode='realtime'
          AND COALESCE(to_jsonb(p)->>'publication_status', 'completed')='completed'
          AND p.updated_at_utc >= ${new Date(lower).toISOString()}
          AND p.updated_at_utc < ${new Date(upper).toISOString()} AND k.rank BETWEEN 1 AND 10
        GROUP BY p.snapshot_id, p.updated_at_utc ORDER BY p.updated_at_utc`,
  ], { readOnly: true });
  const snapshots = replayEditions(rows as Edition[]);
  console.log(JSON.stringify({ version: 1, from, through, snapshots }));
}

main().catch((error: unknown) => {
  const code = (error as { code?: string })?.code;
  const reason = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? "SQL " + code
    : error instanceof Error && ["Invalid KST day", "Invalid arguments", "Invalid range",
      "Inconsistent historical edition"].includes(error.message) ? error.message : "Read or comparison failed";
  console.error(reason + ". Run from the server root with --read-db or --reports and YYYY-MM-DD YYYY-MM-DD (KST, 1–31 days).");
  process.exitCode = 1;
});
