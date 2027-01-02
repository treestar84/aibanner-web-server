import { sql } from "./client";
import { isAllowedBlobImageUrl } from "../blob-image-url";
import { computeTier, REPORT_THRESHOLD_BY_TIER } from "../tier";
import { authorKeyFor } from "../author-key";
import type { AuthedDevice } from "../post-token-auth";

export type ReportTarget = "post" | "image" | "author";
export type Decision = "remove" | "restore" | "dismiss" | "ban";

// 신고와 검토는 모두 같은 글을 먼저 잠근다. READ COMMITTED의 다음 문장이
// 앞선 트랜잭션의 결과를 보므로 동시 신고도 한 번씩 집계된다.
export async function reportPost(postId: number, auth: AuthedDevice, target: ReportTarget) {
  const { deviceId, firstSeenAt, pointsTotal } = auth;
  const eligible = computeTier(firstSeenAt, pointsTotal) >= 2;
  const author = await sql`
    SELECT dp.first_seen_at, dp.points_total FROM expert_picks ep
      LEFT JOIN device_principals dp ON dp.device_id = ep.author_device_id
    WHERE ep.id = ${postId} AND ep.author_type = 'user'
      AND ep.status IN ('visible','hidden_by_report')
      AND ep.author_device_id IS DISTINCT FROM ${deviceId}
      AND (${target}::text <> 'image' OR ep.image_url <> '')`;
  if (!author.length) return { status: 404 } as const;
  const tier = author[0].first_seen_at
    ? computeTier(new Date(author[0].first_seen_at), author[0].points_total) : 2;
  const threshold = REPORT_THRESHOLD_BY_TIER[tier] ?? 3;
  const [locked, accepted, counts] = await sql.transaction([
    sql`SELECT id FROM expert_picks WHERE id = ${postId} AND author_type = 'user'
       AND status IN ('visible','hidden_by_report')
       AND author_device_id IS DISTINCT FROM ${deviceId}
       AND (${target}::text <> 'image' OR image_url <> '') FOR UPDATE`,
    sql`INSERT INTO post_reports (post_id, reporter_device_id, reason, counts_toward_threshold, targets, pending_targets)
       SELECT id, ${deviceId}, 'inappropriate', ${eligible}, ARRAY[${target}::text], ARRAY[${target}::text]
       FROM expert_picks WHERE id = ${postId} AND author_type = 'user'
         AND status IN ('visible','hidden_by_report')
         AND author_device_id IS DISTINCT FROM ${deviceId}
         AND (${target}::text <> 'image' OR image_url <> '')
       ON CONFLICT (post_id, reporter_device_id) DO UPDATE SET
          targets = array_append(post_reports.targets, ${target}::text),
          pending_targets = array_append(post_reports.pending_targets, ${target}::text),
          counts_toward_threshold = CASE WHEN ${target}::text = 'author'
            THEN post_reports.counts_toward_threshold ELSE ${eligible} END
       WHERE NOT (${target}::text = ANY(post_reports.targets))
       RETURNING id`,
    // 작성자 신고만으로 글을 자동으로 내리거나 포인트를 지급하지 않는다.
    sql`WITH totals AS (
        SELECT count(*)::int AS n FROM post_reports WHERE post_id = ${postId}
          AND counts_toward_threshold AND pending_targets && ARRAY['post','image']::text[]
      ), changed AS (
        UPDATE expert_picks ep SET report_count = totals.n,
          status = CASE WHEN totals.n >= ${threshold} THEN 'hidden_by_report' ELSE ep.status END
        FROM totals, expert_picks previous
        WHERE ep.id = ${postId} AND previous.id = ep.id AND ep.author_type = 'user'
          AND ep.status IN ('visible','hidden_by_report')
          AND (ep.report_count <> totals.n OR (ep.status = 'visible' AND totals.n >= ${threshold}))
        RETURNING ep.id, previous.status AS previous_status, ep.status
      ), logged AS (
        INSERT INTO moderation_log (post_id,from_status,to_status,reason,actor)
          SELECT id,'visible','hidden_by_report','report_threshold','system'
          FROM changed WHERE previous_status = 'visible' AND status = 'hidden_by_report'
      ) SELECT n FROM totals`,
  ]);
  if (!locked.length) return { status: 404 } as const;
  if (!accepted.length) return { status: 409 } as const;
  return { status: 200, reportCount: counts[0].n as number, threshold } as const;
}

// 판정 전의 총 대상 수는 같은 기기에서 추가한 신고까지 포함하므로 검토 도중
// 한 건이라도 추가되거나 본문이 수정된 경우 낡은 화면의 처리를 거절할 수 있다.
export async function pendingReports() {
  const rows = await sql`
    SELECT ep.id, ep.title_ko, ep.body_ko, ep.title_en, ep.body_en, ep.image_url,
      ep.status, ep.created_at, ep.author_device_id, ep.version, ep.author_type,
      dp.banned_permanently, dp.device_id IS NOT NULL AS can_moderate_author,
      count(r.id) FILTER (WHERE cardinality(r.pending_targets) > 0)::int AS pending,
      count(r.id) FILTER (WHERE 'author' = ANY(r.pending_targets))::int AS authors,
      count(r.id) FILTER (WHERE 'image' = ANY(r.pending_targets))::int AS images,
      count(r.id) FILTER (WHERE 'post' = ANY(r.pending_targets))::int AS posts,
      count(r.id) FILTER (WHERE r.counts_toward_threshold
         AND r.pending_targets && ARRAY['post','image']::text[])::int AS report_count,
      coalesce(sum(cardinality(r.targets)),0)::int AS revision,
      min(r.created_at) FILTER (WHERE cardinality(r.pending_targets) > 0) AS first_report
    FROM expert_picks ep LEFT JOIN post_reports r ON r.post_id = ep.id
      LEFT JOIN device_principals dp ON dp.device_id = ep.author_device_id
    WHERE ep.author_type = 'user' AND (ep.status = 'hidden_by_report'
       OR EXISTS (SELECT 1 FROM post_reports p WHERE p.post_id = ep.id AND cardinality(p.pending_targets)>0))
    GROUP BY ep.id, dp.device_id
    ORDER BY (ep.status = 'hidden_by_report') DESC, first_report ASC, ep.id ASC
    LIMIT 100`;
  return rows.map(({ author_device_id, image_url, ...row }) => ({
    ...row,
    author_key: authorKeyFor(author_device_id),
    image_url: isAllowedBlobImageUrl(image_url) ? image_url : "",
  }));
}

export async function resolveReports(
  postId: number,
  action: Decision,
  revision: number,
  version: number,
  status: string,
) {
  const [locked, result] = await sql.transaction([
    sql`SELECT id FROM expert_picks WHERE id=${postId} AND author_type='user' FOR UPDATE`,
    sql`WITH subject AS (
      SELECT ep.id, ep.status, ep.author_device_id FROM expert_picks ep
       WHERE ep.id=${postId} AND ep.author_type='user' AND ep.version=${version}
        AND ep.status=${status} AND
         (SELECT coalesce(sum(cardinality(r.targets)),0) FROM post_reports r WHERE r.post_id=ep.id) = ${revision}::bigint
        AND (ep.status='hidden_by_report' OR EXISTS (
         SELECT 1 FROM post_reports r WHERE r.post_id=ep.id AND cardinality(r.pending_targets)>0))
    ), banned AS (
      UPDATE device_principals d SET banned_permanently = true
        FROM subject s WHERE ${action}::text = 'ban' AND d.device_id=s.author_device_id
          AND NOT d.banned_permanently
        RETURNING s.id
    ), resolved AS (
      UPDATE expert_picks ep SET
        status=CASE WHEN ${action}::text = 'remove' THEN 'removed_by_admin'
                    WHEN ${action}::text = 'restore' THEN 'visible' ELSE ep.status END,
        report_count=0
      FROM subject s WHERE ep.id=s.id AND (
        (${action}::text='remove' AND s.status IN ('visible','hidden_by_report')) OR
        (${action}::text='restore' AND s.status='hidden_by_report') OR
        (${action}::text='dismiss' AND s.status IN ('visible','removed_by_admin','removed_by_author')))
      RETURNING ep.id, s.status AS old_status, ep.status
    ), reviewed AS (
      UPDATE post_reports r SET pending_targets = '{}'::text[]
        FROM resolved e WHERE r.post_id=e.id AND cardinality(r.pending_targets)>0
        RETURNING r.reporter_device_id
    ), logged AS (
      INSERT INTO moderation_log (post_id,from_status,to_status,reason,actor)
        SELECT id,old_status,status,'admin_review_' || ${action}::text,'admin' FROM resolved
        UNION ALL SELECT s.id,s.status,s.status,'admin_review_ban','admin'
        FROM subject s JOIN banned b ON s.id=b.id
      RETURNING post_id
    )
    SELECT l.post_id, r.reporter_device_id
    FROM logged l LEFT JOIN post_reports r ON r.post_id=l.post_id AND ${action}::text='remove'
      AND r.counts_toward_threshold AND r.pending_targets && ARRAY['post','image']::text[]`,
  ]);
  if (!locked.length) return { status: 404, reporters: [] };
  if (!result.length) return { status: 409, reporters: [] };
  return { status: 200, reporters: result.flatMap((r) =>
    typeof r.reporter_device_id === "string" ? [r.reporter_device_id] : []) };
}
