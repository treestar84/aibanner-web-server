import { sql } from "./client";
import { mapCommunityPost } from "../community-post";

export async function getPublicCommunityPost(postId: number) {
  const rows = await sql`
      SELECT ep.id, ep.title_ko, ep.body_ko AS body, ep.image_url,
               CASE WHEN ep.author_device_id IS NULL THEN ep.title_en END AS title_en,
               CASE WHEN ep.author_device_id IS NULL THEN ep.body_en END AS body_en, ep.link_url,
             ep.link_domain, ep.author_type, ep.enabled AS expert_enabled,
             COALESCE(dp.nickname, ep.author_label) AS author_nickname,
             dp.device_id AS author_device_id,
             (dp.device_id IS NULL) AS is_admin_authored,
             ep.created_at
      FROM expert_picks ep
      LEFT JOIN device_principals dp ON dp.device_id = ep.author_device_id
      WHERE ep.id = ${postId}
        AND ep.author_type IN ('user', 'editor')
        AND ep.status = 'visible'
      LIMIT 1
    `;
  if (!rows.length) return null;
  const {expert_enabled, ...row} = rows[0];
  return {
    item: mapCommunityPost(row),
    hasExpertPage: row.author_type === "editor" && expert_enabled === true,
  };
}
