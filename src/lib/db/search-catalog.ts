import { snapshotPublicationReadsEnabled } from "@/lib/deferred-rollout";
import { buildManualKeywordId, filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import { literalSearchPattern, type CatalogRecord } from "@/lib/search-catalog";
import { sql } from "./client";
import { acceptsAliasMatch } from "@/lib/pipeline/keyword_identity";
import { normalizeStoredSourceDate, type Keyword, type Source } from "./queries";

export async function readSearchCatalog(query: string): Promise<CatalogRecord | null> {
  // 두 번의 1.25초 한도를 한 회차의 조회 전체에 적용한다. 재시도는 하지 않는다.
  const signal = AbortSignal.timeout(2_500);
  try {
    return await lookup(query, signal);
  } catch (error) {
    // 드라이버가 취소 사유를 일반 연결 오류로 감싸는 경우에도 원래 제한 사유를 남긴다.
    signal.throwIfAborted();
    throw error;
  }
}

async function lookup(query: string, signal: AbortSignal): Promise<CatalogRecord | null> {
  const pattern = literalSearchPattern(query);
  const options = { readOnly: true, fetchOptions: { signal } };
  const [, rows, activeManual] = await sql.transaction([
    sql`SET LOCAL statement_timeout = '750ms'`,
    sql`
      WITH latest AS (
        SELECT s.snapshot_id
        FROM snapshots s
        WHERE s.pipeline_mode = 'realtime' AND (${!snapshotPublicationReadsEnabled()}::boolean OR
               COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed')
          AND EXISTS (SELECT 1 FROM keywords k WHERE k.snapshot_id = s.snapshot_id)
        ORDER BY s.created_at DESC
        LIMIT 1
      ), matches AS (
        SELECT k.*,
          (
            SELECT jsonb_agg(ka.alias)
            FROM keyword_aliases ka
            WHERE ka.canonical_keyword_id = k.keyword_id
              AND EXISTS (
                SELECT 1 FROM keyword_aliases owner
                WHERE owner.canonical_keyword_id = replace(ka.alias, ' ', '_') AND owner.alias = ka.alias
              )
          ) AS registered_names,
          CASE WHEN lower(${query}::text) IN (lower(k.keyword), lower(k.keyword_ko), lower(k.keyword_en))
                         THEN 0 ELSE 1 END AS match_priority
        FROM keywords k JOIN latest USING (snapshot_id)
        WHERE k.keyword ILIKE ${pattern} OR k.keyword_ko ILIKE ${pattern} OR k.keyword_en ILIKE ${pattern}
          OR EXISTS (
            SELECT 1 FROM keyword_aliases ka
            WHERE ka.canonical_keyword_id = k.keyword_id AND ka.alias ILIKE ${pattern}
          )
        ORDER BY match_priority, k.rank, k.keyword_id
        LIMIT 20
      ), first_sources AS (
        SELECT s.id, s.type, s.title, s.title_ko, s.title_en, s.url, s.domain, s.published_at_utc,
               s.snippet, s.image_url, s.created_at
        FROM sources s
        JOIN (SELECT snapshot_id, keyword_id FROM matches ORDER BY match_priority, rank, keyword_id LIMIT 1) m
          USING (snapshot_id, keyword_id)
        ORDER BY s.id LIMIT 100
      )
      SELECT latest.snapshot_id,
             (SELECT jsonb_agg(m ORDER BY match_priority, rank, keyword_id) FROM matches m) AS keywords,
             (SELECT jsonb_agg(s ORDER BY s.id) FROM first_sources s) AS sources
      FROM latest
    `,
    sql`SELECT keyword FROM manual_keywords
        WHERE mode = 'realtime' AND enabled = TRUE AND starts_at <= NOW() AND expires_at > NOW()`,
  ], options);
  const first = rows[0];
  if (!first) return null;
  const matches = (first.keywords ?? []) as (Keyword & { registered_names?: string[] | null })[];
  const activeIds = new Set(activeManual.map(({ keyword }) => buildManualKeywordId("realtime", String(keyword))));
  const keyword = filterActiveSnapshotKeywords(matches, activeIds).find(k => acceptsAliasMatch(k, query)) ?? null;
  const snapshotId = String(first.snapshot_id);
  if (!keyword) return { snapshotId, keyword, sources: [] };

  let sources = (first.sources ?? []) as Source[];
  if (keyword !== matches[0]) {
    // 만료된 수동 키워드나 충돌한 별칭을 건너뛰면 실제 선택한 항목의 출처만 읽는다.
    signal.throwIfAborted();
    const [, selected] = await sql.transaction([
      sql`SET LOCAL statement_timeout = '750ms'`,
      sql`SELECT type, title, title_ko, title_en, url, domain, published_at_utc, snippet, image_url, created_at
          FROM sources
          WHERE snapshot_id = ${snapshotId} AND keyword_id = ${keyword.keyword_id}
          ORDER BY id LIMIT 100`,
    ], options);
    sources = selected as Source[];
  }
  const { registered_names: _names, ...selectedKeyword } = keyword;
  return { snapshotId, keyword: selectedKeyword, sources: sources.map(normalizeStoredSourceDate) };
}
