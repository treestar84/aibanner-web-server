import { withCommunityEnglish } from "@/lib/community-english";
import { sql } from "@/lib/db/client";
import { authorKeyFor } from "@/lib/author-key";
import { makeSection } from "./contract";

/** 한 DB statement의 MVCC 스냅샷에서 5개 인덱스와 본문을 함께 가져온다. */
export async function readCommunitySection() {
  const result = await sql`
    WITH ranked AS (
      SELECT ep.id, ep.title_ko, ep.body_ko AS body, ep.image_url,
               CASE WHEN ep.author_device_id IS NULL THEN ep.title_en END AS title_en,
               CASE WHEN ep.author_device_id IS NULL THEN ep.body_en END AS body_en, ep.link_url, ep.link_domain,
        ep.author_type, COALESCE(dp.nickname,ep.author_label) AS author_nickname,
        ep.author_device_id, (ep.author_device_id IS NULL) AS is_admin_authored,
        ep.created_at, ep.updated_at, COALESCE(cl.like_count,0)::int AS like_count,
        ep.view_count::int AS view_count,
        ROW_NUMBER() OVER (ORDER BY ep.id DESC) AS latest_rank,
        ROW_NUMBER() OVER (ORDER BY (ep.created_at >= NOW()-INTERVAL '30 days') DESC, COALESCE(cl.like_count,0) DESC,ep.id DESC) AS likes_rank,
        ROW_NUMBER() OVER (ORDER BY (ep.created_at >= NOW()-INTERVAL '30 days') DESC,ep.view_count DESC,ep.id DESC) AS views_rank,
        ROW_NUMBER() OVER (PARTITION BY ep.author_type ORDER BY COALESCE(cl.like_count,0) DESC,ep.id DESC) AS type_rank
      FROM expert_picks ep LEFT JOIN device_principals dp ON dp.device_id=ep.author_device_id
      LEFT JOIN content_likes cl ON cl.content_type='expertPicks' AND cl.content_id=ep.id::text
      WHERE ep.status='visible' AND ep.author_type IN ('user','editor')
    ), visible AS (SELECT * FROM ranked WHERE latest_rank<=60 OR likes_rank<=20 OR views_rank<=20 OR type_rank<=10 ORDER BY id DESC)
    SELECT (SELECT COALESCE(jsonb_agg(visible),'[]'::jsonb) FROM visible) AS posts,
      (SELECT COALESCE(jsonb_agg(id),'[]'::jsonb) FROM (SELECT id FROM expert_picks WHERE status<>'visible' AND updated_at>=NOW()-INTERVAL '7 days' ORDER BY updated_at DESC LIMIT 500) hidden) AS deleted_ids
  `;
  const rows = result[0].posts as Record<string, unknown>[];
  const deletedIds = result[0].deleted_ids as number[];
  const indexes: Record<string, number[]> = {};
  const byRank = (rank: string, limit: number, type?: string) =>
    rows
      .filter(
        (r) => Number(r[rank]) <= limit && (!type || r.author_type === type),
      )
      .sort((a, b) => Number(a[rank]) - Number(b[rank]))
      .map((r) => Number(r.id));
  indexes.latest = byRank("latest_rank", 60);
  indexes.likes = byRank("likes_rank", 20).filter(
    (id) =>
      Date.parse(String(rows.find((r) => Number(r.id) === id)?.created_at)) >=
      Date.now() - 30 * 86400000,
  );
  indexes.views = byRank("views_rank", 20).filter(
    (id) =>
      Date.parse(String(rows.find((r) => Number(r.id) === id)?.created_at)) >=
      Date.now() - 30 * 86400000,
  );
  indexes.user = byRank("type_rank", 10, "user");
  indexes.editor = byRank("type_rank", 10, "editor");
  const objects: Record<string, unknown> = {};
  const used = new Set(Object.values(indexes).flat());
  for (const row of rows) {
    if (!used.has(Number(row.id))) continue;
    const {
      author_device_id,
      latest_rank: _latest,
      likes_rank: _likes,
      views_rank: _views,
      type_rank: _type,
      updated_at: _updated,
      ...publicRow
    } = row;
    objects[String(row.id)] = {
      ...withCommunityEnglish(publicRow),
      author_key: authorKeyFor(author_device_id as string | null),
    };
  }
  // 수신시각은 revision에 넣지 않는다. 게시물 삭제/비공개도 objects/indexes 변경으로 전파된다.
  return makeSection(
    { objects, indexes, deletedIds },
    new Date().toISOString(),
  );
}

export async function readOlderCommunity(cursor: number | null) {
  if (cursor === null) return { items: [] };
  const rows =
    await sql`SELECT ep.id,ep.title_ko,ep.body_ko AS body,ep.image_url,
    CASE WHEN ep.author_device_id IS NULL THEN ep.title_en END AS title_en,
    CASE WHEN ep.author_device_id IS NULL THEN ep.body_en END AS body_en,ep.link_url,ep.link_domain,
    ep.author_type,COALESCE(dp.nickname,ep.author_label) AS author_nickname,ep.author_device_id,
    (ep.author_device_id IS NULL) AS is_admin_authored,ep.created_at
    FROM expert_picks ep LEFT JOIN device_principals dp ON dp.device_id=ep.author_device_id
    WHERE ep.status='visible' AND ep.author_type IN ('user','editor') AND ep.id<${cursor}
    ORDER BY ep.id DESC LIMIT 60`;
  return {
    items: rows.map(({ author_device_id, ...rest }) => ({
      ...withCommunityEnglish(rest),
      author_key: authorKeyFor(author_device_id as string | null),
    })),
  };
}
