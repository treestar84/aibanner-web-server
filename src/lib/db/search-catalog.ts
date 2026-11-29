import { snapshotPublicationReadsEnabled } from "@/lib/deferred-rollout";
import { buildManualKeywordId, filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import { literalSearchPattern, type CatalogRecord } from "@/lib/search-catalog";
import { sql } from "./client";
import type { Keyword, Source } from "./queries";

const readOnly = () => ({
  readOnly: true,
  fetchOptions: { signal: AbortSignal.timeout(1_250) },
});

export async function readSearchCatalog(query: string): Promise<CatalogRecord | null> {
  const pattern = literalSearchPattern(query);
  const [, rows, activeManual] = await sql.transaction([
    sql`SET LOCAL statement_timeout = '750ms'`,
    sql`
      WITH latest AS (
        SELECT s.snapshot_id
        FROM snapshots s
        WHERE (${!snapshotPublicationReadsEnabled()}::boolean OR
               COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed')
          AND EXISTS (SELECT 1 FROM keywords k WHERE k.snapshot_id = s.snapshot_id)
        ORDER BY s.created_at DESC
        LIMIT 1
      )
      SELECT latest.snapshot_id, to_jsonb(candidate) AS keyword
      FROM latest
      LEFT JOIN LATERAL (
        SELECT k.* FROM keywords k
        WHERE k.snapshot_id = latest.snapshot_id AND (
          k.keyword ILIKE ${pattern} OR k.keyword_ko ILIKE ${pattern} OR k.keyword_en ILIKE ${pattern}
          OR EXISTS (
            SELECT 1 FROM keyword_aliases ka
            WHERE ka.canonical_keyword_id = k.keyword_id AND ka.alias ILIKE ${pattern}
          )
        )
        ORDER BY k.rank, k.keyword_id
        LIMIT 20
      ) candidate ON TRUE
      ORDER BY candidate.rank, candidate.keyword_id
    `,
    sql`SELECT keyword FROM manual_keywords
        WHERE mode = 'realtime' AND enabled = TRUE AND starts_at <= NOW() AND expires_at > NOW()`,
  ], readOnly());
  if (rows.length === 0) return null;
  const matches = rows.flatMap((row) => row.keyword ? [row.keyword as Keyword] : []);
  const activeIds = new Set(activeManual.map(({ keyword }) => buildManualKeywordId("realtime", String(keyword))));
  const keyword = filterActiveSnapshotKeywords(matches, activeIds)[0] ?? null;
  const snapshotId = String(rows[0].snapshot_id);
  if (!keyword) return { snapshotId, keyword, sources: [] };

  const [, sources] = await sql.transaction([
    sql`SET LOCAL statement_timeout = '750ms'`,
    sql`SELECT type, title, title_ko, title_en, url, domain, published_at_utc, snippet, image_url
        FROM sources
        WHERE snapshot_id = ${snapshotId} AND keyword_id = ${keyword.keyword_id}
        ORDER BY id LIMIT 100`,
  ], readOnly());
  return { snapshotId, keyword, sources: sources as Source[] };
}
