import { articleImage, isArticleLink } from "@/lib/article-link";
import { snapshotPublicationEnabled, snapshotPublicationReadsEnabled } from "@/lib/deferred-rollout";
import { knownPublicationTime, publicationDateHealth } from "@/lib/pipeline/source_publication_time";
import { literalSearchPattern } from "@/lib/search-catalog";
import { keywordViewLifecycleDays } from "@/lib/api/bounded_integer";
import { sql } from "./client";
import { expireNaverSources } from "./source-retention";
import {
  buildExtendedManualKeywordWindow,
  buildManualKeywordId,
  buildManualKeywordWindow,
  normalizeManualKeywordText,
  sanitizeManualKeywordTtlHours,
} from "@/lib/manual-keywords";
import {
  buildYoutubeThumbnailUrl,
  normalizeManualYoutubeText,
} from "@/lib/manual-youtube";
import { buildYoutubeChannelUrl, youtubeChannelIdentity } from "@/lib/youtube-recommend-channels";
import type {
  YouTubeVideoFilter,
  YouTubeVideoType,
} from "@/lib/youtube-video-type";
import type { PipelineMode } from "@/lib/pipeline/mode";
import { acceptsAliasMatch, buildAliasLookupKeys, type KeywordNameRecord } from "@/lib/pipeline/keyword_identity";
import { loadKeywordSparklines, type KeywordDailyCount } from "./keyword-sparkline";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Snapshot {
  /** Public updates in the preceding day, returned with the latest listing in one query. */
  publication_times?: string[];
  snapshot_id: string;
  pipeline_mode: PipelineMode;
  updated_at_utc: string;
  next_update_at_utc: string;
  created_at: string;
}

export interface Keyword {
  snapshot_id: string;
  keyword_id: string;
  keyword: string;
  keyword_ko: string;
  keyword_en: string;
  rank: number;
  delta_rank: number;
  is_new: boolean;
  score: number;
  score_recency: number;
  score_frequency: number;
  score_authority: number;
  score_velocity: number;
  score_engagement: number;
  score_internal: number;
  summary_short: string;
  summary_short_en: string;
  bullets_ko: string;
  bullets_en: string;
  primary_type: "news" | "social" | "data" | "web" | "video" | "image";
  top_source_title: string | null;
  top_source_title_ko: string | null;
  top_source_title_en: string | null;
  top_source_url: string | null;
  top_source_domain: string | null;
  top_source_image_url: string | null;
  /** 순위 밖에 묶어 보여줄 소식의 종류. 순위가 있는 소식은 비어 있다. */
  group_key?: string | null;
  created_at: string;
}

export interface Source {
  id: number;
  snapshot_id: string;
  keyword_id: string;
  type: "news" | "social" | "data" | "web" | "video" | "image";
  title: string;
  url: string;
  domain: string;
  published_at_utc: string | null;
  snippet: string | null;
  image_url: string;
  title_ko: string | null;
  title_en: string | null;
  provider: string | null;
  created_at: string;
}

export interface HotKeyword extends Keyword {
  hot_expires_at_utc: string;
  snapshot_updated_at_utc: string;
  view_count: number;
  last_viewed_at: string | null;
}

export interface RetentionCounts {
  aggregatedRows: number;
  deletedDailyStats: number;
  deletedSources: number;
  deletedNaverSources: number;
  deletedKeywords: number;
  deletedSnapshots: number;
  deletedKeywordAliases: number;
  deletedKeywordViewCounts: number;
  deletedKeywordViewEvents: number;
  deletedYoutubeVideos: number;
}

export interface SourceIngestionState {
  source_key: string;
  last_success_at_utc: string | null;
  last_published_at_utc: string | null;
  last_item_count: number;
  last_window_hours: number;
  updated_at: string;
}

export interface ManualKeyword {
  id: number;
  keyword: string;
  mode: PipelineMode;
  ttl_hours: number;
  enabled: boolean;
  starts_at: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
  remaining_seconds: number;
  is_active: boolean;
}

interface ManualKeywordRow {
  id: number;
  keyword: string;
  mode: PipelineMode;
  ttl_hours: number;
  enabled: boolean;
  starts_at: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
  remaining_seconds: number | string;
  is_active: boolean;
}

export interface ManualYoutubeLink {
  id: number;
  video_id: string;
  title: string;
  channel_name: string;
  video_url: string;
  thumbnail_url: string;
  published_at: string;
  video_type: YouTubeVideoType;
  created_at: string;
  updated_at: string;
}

interface ManualYoutubeLinkRow extends ManualYoutubeLink {}

export interface YoutubeRecommendChannel {
  id: number;
  channel_id: string;
  channel_name: string;
  channel_handle: string;
  channel_url: string;
  latest_uploaded_at: string | null;
  created_at: string;
  updated_at: string;
}

interface YoutubeRecommendChannelRow extends YoutubeRecommendChannel {}

function toManualKeyword(row: ManualKeywordRow): ManualKeyword {
  return {
    ...row,
    remaining_seconds: Math.max(0, Number(row.remaining_seconds ?? 0)),
  };
}

function toManualYoutubeLink(row: ManualYoutubeLinkRow): ManualYoutubeLink {
  return row;
}

function toYoutubeRecommendChannel(
  row: YoutubeRecommendChannelRow,
): YoutubeRecommendChannel {
  return {
    ...row,
    ...youtubeChannelIdentity(row.channel_id, row.channel_name, row.channel_handle),
  };
}

// ─── Manual keyword queries ───────────────────────────────────────────────────

export async function listManualKeywords(
  mode?: PipelineMode,
): Promise<ManualKeyword[]> {
  const rows = mode
    ? ((await sql`
      SELECT
        mk.*,
        GREATEST(0, EXTRACT(EPOCH FROM (mk.expires_at - NOW())))::int AS remaining_seconds,
        (
          mk.enabled = TRUE
          AND mk.starts_at <= NOW()
          AND mk.expires_at > NOW()
        ) AS is_active
      FROM manual_keywords mk
      WHERE mk.mode = ${mode}
      ORDER BY mk.enabled DESC, mk.expires_at DESC, mk.created_at DESC
      LIMIT 300
    `) as ManualKeywordRow[])
    : ((await sql`
      SELECT
        mk.*,
        GREATEST(0, EXTRACT(EPOCH FROM (mk.expires_at - NOW())))::int AS remaining_seconds,
        (
          mk.enabled = TRUE
          AND mk.starts_at <= NOW()
          AND mk.expires_at > NOW()
        ) AS is_active
      FROM manual_keywords mk
      ORDER BY mk.enabled DESC, mk.expires_at DESC, mk.created_at DESC
      LIMIT 300
    `) as ManualKeywordRow[]);

  return rows.map(toManualKeyword);
}

export async function getActiveManualKeywords(
  mode: PipelineMode,
): Promise<ManualKeyword[]> {
  const rows = (await sql`
    SELECT
      mk.*,
      GREATEST(0, EXTRACT(EPOCH FROM (mk.expires_at - NOW())))::int AS remaining_seconds,
      (
        mk.enabled = TRUE
        AND mk.starts_at <= NOW()
        AND mk.expires_at > NOW()
      ) AS is_active
    FROM manual_keywords mk
    WHERE mk.mode = ${mode}
      AND mk.enabled = TRUE
      AND mk.starts_at <= NOW()
      AND mk.expires_at > NOW()
    ORDER BY mk.created_at DESC, mk.id DESC
  `) as ManualKeywordRow[];

  return rows.map(toManualKeyword);
}

export async function getActiveManualKeywordIds(
  mode: PipelineMode,
): Promise<Set<string>> {
  return (await getActiveManualKeywordVisibility(mode)).ids;
}

export async function getActiveManualKeywordVisibility(mode: PipelineMode) {
  const items = await getActiveManualKeywords(mode);
  const expiries = new Map(items.map((item) =>
    [buildManualKeywordId(mode, item.keyword), item.expires_at] as const));
  return { ids: new Set(expiries.keys()), expiries };
}

export async function getManualKeywordById(
  id: number,
): Promise<ManualKeyword | null> {
  const rows = (await sql`
    SELECT
      mk.*,
      GREATEST(0, EXTRACT(EPOCH FROM (mk.expires_at - NOW())))::int AS remaining_seconds,
      (
        mk.enabled = TRUE
        AND mk.starts_at <= NOW()
        AND mk.expires_at > NOW()
      ) AS is_active
    FROM manual_keywords mk
    WHERE mk.id = ${id}
    LIMIT 1
  `) as ManualKeywordRow[];

  return rows[0] ? toManualKeyword(rows[0]) : null;
}

export async function upsertManualKeyword(input: {
  keyword: string;
  mode?: PipelineMode;
  ttlHours?: number;
}): Promise<ManualKeyword> {
  const keyword = normalizeManualKeywordText(input.keyword);
  if (!keyword) {
    throw new Error("keyword is required");
  }

  const mode = input.mode ?? "realtime";
  const ttlHours = sanitizeManualKeywordTtlHours(input.ttlHours ?? 6);
  const window = buildManualKeywordWindow(ttlHours);

  const existingRows = (await sql`
    SELECT id
    FROM manual_keywords
    WHERE mode = ${mode}
      AND lower(keyword) = lower(${keyword})
    ORDER BY enabled DESC, expires_at DESC, id DESC
    LIMIT 1
  `) as { id: number }[];
  const existingId = existingRows[0]?.id;

  const rows = existingId
    ? ((await sql`
      UPDATE manual_keywords
      SET keyword = ${keyword},
          ttl_hours = ${ttlHours},
          enabled = TRUE,
          starts_at = ${window.startsAt},
          expires_at = ${window.expiresAt},
          updated_at = NOW()
      WHERE id = ${existingId}
      RETURNING
        *,
        GREATEST(0, EXTRACT(EPOCH FROM (expires_at - NOW())))::int AS remaining_seconds,
        (
          enabled = TRUE
          AND starts_at <= NOW()
          AND expires_at > NOW()
        ) AS is_active
    `) as ManualKeywordRow[])
    : ((await sql`
      INSERT INTO manual_keywords (
        keyword,
        mode,
        ttl_hours,
        enabled,
        starts_at,
        expires_at,
        created_at,
        updated_at
      )
      VALUES (
        ${keyword},
        ${mode},
        ${ttlHours},
        TRUE,
        ${window.startsAt},
        ${window.expiresAt},
        NOW(),
        NOW()
      )
      RETURNING
        *,
        GREATEST(0, EXTRACT(EPOCH FROM (expires_at - NOW())))::int AS remaining_seconds,
        (
          enabled = TRUE
          AND starts_at <= NOW()
          AND expires_at > NOW()
        ) AS is_active
    `) as ManualKeywordRow[]);

  return toManualKeyword(rows[0]);
}

export async function extendManualKeyword(
  id: number,
  ttlHours: number,
): Promise<ManualKeyword | null> {
  const current = await getManualKeywordById(id);
  if (!current) return null;

  const sanitizedTtlHours = sanitizeManualKeywordTtlHours(ttlHours);
  const window = buildExtendedManualKeywordWindow(
    {
      enabled: current.enabled,
      startsAt: current.starts_at,
      expiresAt: current.expires_at,
    },
    sanitizedTtlHours,
  );

  const rows = (await sql`
    UPDATE manual_keywords
    SET ttl_hours = ${sanitizedTtlHours},
        enabled = TRUE,
        starts_at = ${window.startsAt},
        expires_at = ${window.expiresAt},
        updated_at = NOW()
    WHERE id = ${id}
    RETURNING
      *,
      GREATEST(0, EXTRACT(EPOCH FROM (expires_at - NOW())))::int AS remaining_seconds,
      (
        enabled = TRUE
        AND starts_at <= NOW()
        AND expires_at > NOW()
      ) AS is_active
  `) as ManualKeywordRow[];

  return rows[0] ? toManualKeyword(rows[0]) : null;
}

export async function setManualKeywordEnabled(
  id: number,
  enabled: boolean,
): Promise<ManualKeyword | null> {
  const current = await getManualKeywordById(id);
  if (!current) return null;

  const shouldRestartWindow =
    enabled && new Date(current.expires_at).getTime() <= Date.now();
  const window = shouldRestartWindow
    ? buildManualKeywordWindow(current.ttl_hours)
    : null;

  const rows = (await sql`
    UPDATE manual_keywords
    SET enabled = ${enabled},
        starts_at = CASE
          WHEN ${enabled} AND ${window?.startsAt ?? null} IS NOT NULL THEN ${window?.startsAt ?? null}
          ELSE starts_at
        END,
        expires_at = CASE
          WHEN ${enabled} AND ${window?.expiresAt ?? null} IS NOT NULL THEN ${window?.expiresAt ?? null}
          ELSE expires_at
        END,
        updated_at = NOW()
    WHERE id = ${id}
    RETURNING
      *,
      GREATEST(0, EXTRACT(EPOCH FROM (expires_at - NOW())))::int AS remaining_seconds,
      (
        enabled = TRUE
        AND starts_at <= NOW()
        AND expires_at > NOW()
      ) AS is_active
  `) as ManualKeywordRow[];

  return rows[0] ? toManualKeyword(rows[0]) : null;
}

export async function deleteManualKeyword(id: number): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM manual_keywords
    WHERE id = ${id}
    RETURNING id
  `) as { id: number }[];

  return rows.length > 0;
}

// ─── Manual YouTube link queries ──────────────────────────────────────────────

export async function listManualYoutubeLinks(): Promise<ManualYoutubeLink[]> {
  const rows = (await sql`
    SELECT
      id,
      video_id,
      title,
      channel_name,
      video_url,
      thumbnail_url,
      published_at,
      video_type,
      created_at,
      updated_at
    FROM manual_youtube_links
    ORDER BY updated_at DESC, id DESC
    LIMIT 300
  `) as ManualYoutubeLinkRow[];

  return rows.map(toManualYoutubeLink);
}

export async function getManualYoutubeLinkById(
  id: number,
): Promise<ManualYoutubeLink | null> {
  const rows = (await sql`
    SELECT
      id,
      video_id,
      title,
      channel_name,
      video_url,
      thumbnail_url,
      published_at,
      video_type,
      created_at,
      updated_at
    FROM manual_youtube_links
    WHERE id = ${id}
    LIMIT 1
  `) as ManualYoutubeLinkRow[];

  return rows[0] ? toManualYoutubeLink(rows[0]) : null;
}

export async function upsertManualYoutubeLink(input: {
  videoId: string;
  title: string;
  channelName?: string;
  videoUrl: string;
  publishedAt: string;
  videoType?: YouTubeVideoType;
}): Promise<ManualYoutubeLink> {
  const videoId = input.videoId.trim();
  const title = normalizeManualYoutubeText(input.title);
  const channelName = normalizeManualYoutubeText(input.channelName ?? "");
  const videoUrl = input.videoUrl.trim();
  const publishedAt = input.publishedAt;
  const videoType = input.videoType ?? "unknown";

  if (!videoId) throw new Error("videoId is required");
  if (!title) throw new Error("title is required");
  if (!videoUrl) throw new Error("videoUrl is required");
  if (!publishedAt) throw new Error("publishedAt is required");

  const thumbnailUrl = buildYoutubeThumbnailUrl(videoId);

  const rows = (await sql`
    INSERT INTO manual_youtube_links (
      video_id,
      title,
      channel_name,
      video_url,
      thumbnail_url,
      published_at,
      video_type,
      created_at,
      updated_at
    )
    VALUES (
      ${videoId},
      ${title},
      ${channelName},
      ${videoUrl},
      ${thumbnailUrl},
      ${publishedAt},
      ${videoType},
      NOW(),
      NOW()
    )
    ON CONFLICT (video_id) DO UPDATE
    SET
      title = EXCLUDED.title,
      channel_name = EXCLUDED.channel_name,
      video_url = EXCLUDED.video_url,
      thumbnail_url = EXCLUDED.thumbnail_url,
      published_at = EXCLUDED.published_at,
      video_type = CASE
        WHEN EXCLUDED.video_type <> 'unknown' THEN EXCLUDED.video_type
        ELSE manual_youtube_links.video_type
      END,
      updated_at = NOW()
    RETURNING
      id,
      video_id,
      title,
      channel_name,
      video_url,
      thumbnail_url,
      published_at,
      video_type,
      created_at,
      updated_at
  `) as ManualYoutubeLinkRow[];

  return toManualYoutubeLink(rows[0]);
}

export async function updateManualYoutubeLink(
  id: number,
  input: {
    videoId: string;
    title: string;
    channelName?: string;
    videoUrl: string;
    publishedAt: string;
    videoType?: YouTubeVideoType;
  },
): Promise<ManualYoutubeLink | null> {
  const current = await getManualYoutubeLinkById(id);
  if (!current) return null;

  const videoId = input.videoId.trim();
  const title = normalizeManualYoutubeText(input.title);
  const channelName = normalizeManualYoutubeText(input.channelName ?? "");
  const videoUrl = input.videoUrl.trim();
  const publishedAt = input.publishedAt;
  const requestedVideoType = input.videoType ?? "unknown";
  const videoType =
    requestedVideoType === "unknown" && current.video_id === videoId
      ? current.video_type
      : requestedVideoType;

  if (!videoId) throw new Error("videoId is required");
  if (!title) throw new Error("title is required");
  if (!videoUrl) throw new Error("videoUrl is required");
  if (!publishedAt) throw new Error("publishedAt is required");

  const conflictRows = (await sql`
    SELECT id
    FROM manual_youtube_links
    WHERE video_id = ${videoId}
      AND id <> ${id}
    LIMIT 1
  `) as { id: number }[];
  if (conflictRows[0]) {
    throw new Error("이미 등록된 YouTube 영상입니다.");
  }

  const rows = (await sql`
    UPDATE manual_youtube_links
    SET
      video_id = ${videoId},
      title = ${title},
      channel_name = ${channelName},
      video_url = ${videoUrl},
      thumbnail_url = ${buildYoutubeThumbnailUrl(videoId)},
      published_at = ${publishedAt},
      video_type = ${videoType},
      updated_at = NOW()
    WHERE id = ${id}
    RETURNING
      id,
      video_id,
      title,
      channel_name,
      video_url,
      thumbnail_url,
      published_at,
      video_type,
      created_at,
      updated_at
  `) as ManualYoutubeLinkRow[];

  return rows[0] ? toManualYoutubeLink(rows[0]) : null;
}

export async function deleteManualYoutubeLink(id: number): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM manual_youtube_links
    WHERE id = ${id}
    RETURNING id
  `) as { id: number }[];

  return rows.length > 0;
}

// ─── YouTube recommend channel queries ───────────────────────────────────────

export async function listYoutubeRecommendChannels(): Promise<
  YoutubeRecommendChannel[]
> {
  const rows = (await sql`
    SELECT
      yrc.id,
      yrc.channel_id,
      yrc.channel_name,
      yrc.channel_handle,
      yrc.channel_url,
      latest_video.latest_uploaded_at,
      yrc.created_at,
      yrc.updated_at
    FROM youtube_recommend_channels yrc
    LEFT JOIN (
      SELECT
        channel_id,
        MAX(published_at) AS latest_uploaded_at
      FROM youtube_videos
      GROUP BY channel_id
    ) latest_video
      ON latest_video.channel_id = yrc.channel_id
    ORDER BY yrc.updated_at DESC, yrc.id DESC
    LIMIT 300
  `) as YoutubeRecommendChannelRow[];

  return rows.map(toYoutubeRecommendChannel);
}

export async function getYoutubeRecommendChannelById(
  id: number,
): Promise<YoutubeRecommendChannel | null> {
  const rows = (await sql`
    SELECT
      yrc.id,
      yrc.channel_id,
      yrc.channel_name,
      yrc.channel_handle,
      yrc.channel_url,
      (
        SELECT MAX(yv.published_at)
        FROM youtube_videos yv
        WHERE yv.channel_id = yrc.channel_id
      ) AS latest_uploaded_at,
      yrc.created_at,
      yrc.updated_at
    FROM youtube_recommend_channels yrc
    WHERE yrc.id = ${id}
    LIMIT 1
  `) as YoutubeRecommendChannelRow[];

  return rows[0] ? toYoutubeRecommendChannel(rows[0]) : null;
}

export async function upsertYoutubeRecommendChannel(input: {
  channelId: string;
  channelName: string;
  channelHandle?: string;
  channelUrl?: string;
}): Promise<YoutubeRecommendChannel> {
  const channelId = input.channelId.trim();
  const channelName = normalizeManualYoutubeText(input.channelName);
  const channelHandle = normalizeManualYoutubeText(input.channelHandle ?? "");
  if (!channelId) throw new Error("channelId is required");
  if (!channelName) throw new Error("channelName is required");
  const channelUrl = buildYoutubeChannelUrl(channelId);
  if (input.channelUrl && input.channelUrl.trim() !== channelUrl) {
    throw new Error("채널 주소와 채널 ID가 다릅니다.");
  }

  const rows = (await sql`
    INSERT INTO youtube_recommend_channels (
      channel_id,
      channel_name,
      channel_handle,
      channel_url,
      created_at,
      updated_at
    )
    VALUES (
      ${channelId},
      ${channelName},
      ${channelHandle},
      ${channelUrl},
      NOW(),
      NOW()
    )
    ON CONFLICT (channel_id) DO UPDATE
    SET
      channel_name = EXCLUDED.channel_name,
      channel_handle = EXCLUDED.channel_handle,
      channel_url = EXCLUDED.channel_url,
      updated_at = NOW()
    RETURNING
      id,
      channel_id,
      channel_name,
      channel_handle,
      channel_url,
      NULL::timestamptz AS latest_uploaded_at,
      created_at,
      updated_at
  `) as YoutubeRecommendChannelRow[];

  return toYoutubeRecommendChannel(rows[0]);
}

export async function updateYoutubeRecommendChannel(
  id: number,
  input: {
    channelId: string;
    channelName: string;
    channelHandle?: string;
    channelUrl?: string;
  },
): Promise<YoutubeRecommendChannel | null> {
  const current = await getYoutubeRecommendChannelById(id);
  if (!current) return null;

  const channelId = input.channelId.trim();
  const channelName = normalizeManualYoutubeText(input.channelName);
  const channelHandle = normalizeManualYoutubeText(input.channelHandle ?? "");
  if (!channelId) throw new Error("channelId is required");
  if (!channelName) throw new Error("channelName is required");
  const channelUrl = buildYoutubeChannelUrl(channelId);
  if (input.channelUrl && input.channelUrl.trim() !== channelUrl) {
    throw new Error("채널 주소와 채널 ID가 다릅니다.");
  }

  const conflictRows = (await sql`
    SELECT id
    FROM youtube_recommend_channels
    WHERE channel_id = ${channelId}
      AND id <> ${id}
    LIMIT 1
  `) as { id: number }[];
  if (conflictRows[0]) {
    throw new Error("이미 등록된 YouTube 채널입니다.");
  }

  const rows = (await sql`
    UPDATE youtube_recommend_channels
    SET
      channel_id = ${channelId},
      channel_name = ${channelName},
      channel_handle = ${channelHandle},
      channel_url = ${channelUrl},
      updated_at = NOW()
    WHERE id = ${id}
    RETURNING
      id,
      channel_id,
      channel_name,
      channel_handle,
      channel_url,
      NULL::timestamptz AS latest_uploaded_at,
      created_at,
      updated_at
  `) as YoutubeRecommendChannelRow[];

  return rows[0] ? toYoutubeRecommendChannel(rows[0]) : null;
}

export async function deleteYoutubeRecommendChannel(
  id: number,
): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM youtube_recommend_channels
    WHERE id = ${id}
    RETURNING id
  `) as { id: number }[];

  return rows.length > 0;
}

// 기존 스키마에서도 읽을 수 있으며, reader flag가 꺼지면 publication 필터를 건너뛴다.
// ─── Snapshot queries ─────────────────────────────────────────────────────────

export async function getLatestSnapshot(
  mode?: PipelineMode,
): Promise<Snapshot | null> {
  const rows = mode
    ? ((await sql`
      SELECT * FROM snapshots
      WHERE (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(snapshots)->>'publication_status', 'completed') = 'completed') AND pipeline_mode = ${mode}
      ORDER BY created_at DESC
      LIMIT 1
    `) as Snapshot[])
    : ((await sql`
      SELECT * FROM snapshots
      WHERE (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(snapshots)->>'publication_status', 'completed') = 'completed')
      ORDER BY created_at DESC
      LIMIT 1
    `) as Snapshot[]);
  return rows[0] ?? null;
}

export async function getLatestSnapshotWithKeywords(
  mode?: PipelineMode,
  completedOnly = snapshotPublicationReadsEnabled(),
): Promise<Snapshot | null> {
  const rows = await sql`
    WITH latest AS (
      SELECT s.* FROM snapshots s
      WHERE (${!completedOnly}::boolean OR COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed')
        AND (${mode ?? null}::text IS NULL OR s.pipeline_mode = ${mode ?? null})
        AND EXISTS (SELECT 1 FROM keywords k WHERE k.snapshot_id = s.snapshot_id)
      ORDER BY s.created_at DESC LIMIT 1
    )
    SELECT latest.*, (
      SELECT json_agg(h.updated_at_utc ORDER BY h.updated_at_utc)
      FROM snapshots h
      WHERE h.pipeline_mode = latest.pipeline_mode
        AND h.updated_at_utc BETWEEN latest.updated_at_utc - INTERVAL '24 hours' AND latest.updated_at_utc
        AND COALESCE(to_jsonb(h)->>'publication_status', 'completed') = 'completed'
        AND EXISTS (SELECT 1 FROM keywords k WHERE k.snapshot_id = h.snapshot_id)
    ) AS publication_times FROM latest` as Snapshot[];
  return rows[0] ?? null;
}

export async function getRecentSnapshots(
  limit: number,
  mode?: PipelineMode,
): Promise<Snapshot[]> {
  if (mode) {
    return (await sql`
      SELECT * FROM snapshots
      WHERE (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(snapshots)->>'publication_status', 'completed') = 'completed') AND pipeline_mode = ${mode}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `) as Snapshot[];
  }

  return (await sql`
    SELECT * FROM snapshots
    WHERE (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(snapshots)->>'publication_status', 'completed') = 'completed')
    ORDER BY created_at DESC
    LIMIT ${limit}
  `) as Snapshot[];
}

export async function getSourceIngestionStates(): Promise<
  SourceIngestionState[]
> {
  return (await sql`
    SELECT *
    FROM source_ingestion_state
  `) as SourceIngestionState[];
}

export type SourceCheckpoint = Omit<SourceIngestionState, "updated_at">;

export function writeSourceCheckpoints(states: readonly SourceCheckpoint[]) {
  return sql`
    INSERT INTO source_ingestion_state (
      source_key, last_success_at_utc, last_published_at_utc, last_item_count, last_window_hours
    )
    SELECT source_key, last_success_at_utc, last_published_at_utc, last_item_count, last_window_hours
    FROM jsonb_populate_recordset(NULL::source_ingestion_state, ${JSON.stringify(states)}::jsonb)
    ORDER BY source_key
    ON CONFLICT (source_key) DO UPDATE SET
      last_success_at_utc = EXCLUDED.last_success_at_utc,
      last_published_at_utc = EXCLUDED.last_published_at_utc,
      last_item_count = EXCLUDED.last_item_count,
      last_window_hours = EXCLUDED.last_window_hours,
      updated_at = NOW()
    WHERE source_ingestion_state.last_success_at_utc IS NULL
       OR source_ingestion_state.last_success_at_utc <= EXCLUDED.last_success_at_utc
  `;
}

export async function upsertSourceIngestionState(state: SourceCheckpoint): Promise<void> {
  await writeSourceCheckpoints([state]);
}

/** 최근 회차에서 요약이 있는 소식. 같은 소식의 요약과 출처를 다시 쓸 때 찾아본다. */
export async function getSummarizedKeywords(
  snapshotIds: readonly string[],
): Promise<Keyword[]> {
  if (snapshotIds.length === 0) return [];
  return (await sql`
    SELECT * FROM keywords
    WHERE snapshot_id = ANY(${[...snapshotIds]}) AND summary_short <> ''
    ORDER BY created_at DESC
  `) as Keyword[];
}

export async function getSnapshotById(
  snapshotId: string,
): Promise<Snapshot | null> {
  const rows = (await sql`
    SELECT * FROM snapshots
    WHERE snapshot_id = ${snapshotId}
      AND (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(snapshots)->>'publication_status', 'completed') = 'completed')
  `) as Snapshot[];
  return rows[0] ?? null;
}

export async function assertSnapshotPublicationSchema(): Promise<void> {
  await sql`SELECT publication_status FROM snapshots LIMIT 0`;
}

/** 수집·번역이 끝난 한 항목. 스냅샷 ID와 출처의 소유자는 저장할 때 한 곳에서 부여한다. */
export interface SnapshotEntry {
  keyword: Omit<Keyword, "snapshot_id" | "created_at">;
  sources: Omit<Source, "id" | "snapshot_id" | "keyword_id" | "created_at">[];
  aliases: readonly string[];
}

function aliasesForEntry({ keyword, aliases }: SnapshotEntry) {
  const names = [...new Set(aliases.flatMap((alias) => buildAliasLookupKeys(alias)))].slice(0, 60);
  return names.map((alias) => ({
    canonical_keyword_id: keyword.keyword_id,
    alias,
    lang: detectAliasLang(alias),
  }));
}

/**
 * 외부 호출이 모두 끝난 뒤에만 트랜잭션을 연다. 기존 스키마에서도 목록·상세·출처와
 * 수집 시각을 한 번에 공개한다. 같은 분의 다른 실행은 기존 회차에 행을 섞지 못한다.
 */
export async function persistSnapshot(
  snapshot: Omit<Snapshot, "created_at">,
  entries: readonly SnapshotEntry[],
  checkpoints: readonly SourceCheckpoint[],
  candidates: readonly Omit<SnapshotCandidate, "snapshot_id">[],
  run?: import("./pipeline-guards").RunSlot,
): Promise<ReturnType<typeof publicationDateHealth>> {
  const snapshotId = snapshot.snapshot_id;
  const expectedCount = entries.length;
  const keywords = entries.map(({ keyword }) => keyword);
  if (!expectedCount || new Set(keywords.map((k) => k.keyword_id)).size !== expectedCount ||
      keywords.some((k, index) => !k.keyword_id.trim() || k.rank !== index + 1)) {
    throw new Error("Invalid snapshot ranks or keyword IDs");
  }

  const ids = new Set(candidates.map(c => c.keyword_normalized));
  if (candidates.length !== expectedCount || ids.size !== expectedCount ||
      keywords.some(k => !ids.has(k.keyword_id))) throw new Error("Snapshot candidate IDs do not match");
  const sources = entries.flatMap(({ keyword, sources }) => {
    if (keyword.top_source_url && !sources.some((source) => source.url === keyword.top_source_url)) {
      throw new Error("Snapshot primary article missing from sources");
    }
    const unique = new Map(sources.map((source) => [`${source.type}:${source.url}`, source]));
    return [...unique.values()].map((source) => ({
      ...source,
      keyword_id: keyword.keyword_id,
      published_at_utc: knownPublicationTime(source.published_at_utc),
    }));
  });
  const dateHealth = publicationDateHealth(sources);
  const guarded = snapshotPublicationEnabled();
  const queries = [
    guarded
      ? sql`INSERT INTO snapshots (snapshot_id, pipeline_mode, updated_at_utc, next_update_at_utc, publication_status)
          VALUES (${snapshotId}, ${snapshot.pipeline_mode}, ${snapshot.updated_at_utc}, ${snapshot.next_update_at_utc}, 'building')`
      : sql`INSERT INTO snapshots (snapshot_id, pipeline_mode, updated_at_utc, next_update_at_utc)
          VALUES (${snapshotId}, ${snapshot.pipeline_mode}, ${snapshot.updated_at_utc}, ${snapshot.next_update_at_utc})`,
    sql`
      INSERT INTO keywords (
        snapshot_id, keyword_id, keyword, keyword_ko, keyword_en, rank, delta_rank, is_new,
        score, score_recency, score_frequency, score_authority, score_velocity, score_engagement, score_internal,
        summary_short, summary_short_en, bullets_ko, bullets_en, primary_type, group_key,
        top_source_title, top_source_title_ko, top_source_title_en, top_source_url, top_source_domain, top_source_image_url
      )
      SELECT ${snapshotId}, keyword_id, keyword, keyword_ko, keyword_en, rank, delta_rank, is_new,
        score, score_recency, score_frequency, score_authority, score_velocity, score_engagement, score_internal,
        summary_short, summary_short_en, bullets_ko, bullets_en, primary_type, group_key,
        top_source_title, top_source_title_ko, top_source_title_en, top_source_url, top_source_domain, top_source_image_url
      FROM jsonb_populate_recordset(NULL::keywords, ${JSON.stringify(keywords)}::jsonb)
    `,
    sql`
      INSERT INTO sources (snapshot_id, keyword_id, type, title, url, domain, published_at_utc,
                           snippet, image_url, title_ko, title_en, provider)
      SELECT ${snapshotId}, keyword_id, type, title, url, domain, published_at_utc,
             snippet, image_url, title_ko, title_en, provider
      FROM jsonb_populate_recordset(NULL::sources, ${JSON.stringify(sources)}::jsonb)
    `,
    sql`
      INSERT INTO keyword_aliases (canonical_keyword_id, alias, lang)
      SELECT canonical_keyword_id, alias, lang
      FROM jsonb_populate_recordset(NULL::keyword_aliases, ${JSON.stringify(entries.flatMap(aliasesForEntry))}::jsonb)
      ORDER BY canonical_keyword_id, alias
      ON CONFLICT (canonical_keyword_id, alias) DO NOTHING
    `,
    writeSnapshotCandidates(snapshotId, candidates),
    writeSourceCheckpoints(checkpoints),
  ];
  // 동시에 끝난 회차에 공통 체크포인트가 없더라도 일별 재계산은 순서대로 한다.
  // 잠금과 집계를 별도 문장으로 실행해야 대기 중 커밋된 회차도 다음 SELECT에서 보인다.
  // 트랜잭션 종료 시 자동 해제되며 목록을 읽는 요청은 잠그지 않는다.
  queries.push(sql`SELECT pg_advisory_xact_lock('keyword_daily_stats'::regclass::int, 0)`);
  if (guarded) {
    queries.push(sql`UPDATE snapshots SET publication_status='completed'
      WHERE snapshot_id=${snapshotId} AND (SELECT COUNT(*) FROM keywords WHERE snapshot_id=${snapshotId}) = ${expectedCount}
      RETURNING snapshot_id`);
  }
  // 발행을 선점한 실행만 완료할 수 있다. DB에서 실제로 연결된 후보까지 대조한다.
  // Neon 일괄 트랜잭션은 커밋 뒤에 결과를 돌려주므로 0건일 때 같은 트랜잭션에서 실패시킨다.
  if (run) {
    queries.push(sql`WITH finished AS (
      UPDATE snapshot_runs r SET status='published', snapshot_id=${snapshotId}, finished_at=NOW()
      WHERE r.mode=${run.mode} AND r.slot_utc=${run.slot.toISOString()}
        AND r.trigger_id IS NOT DISTINCT FROM ${run.triggerId} AND r.status='running'
        AND EXISTS (SELECT 1 FROM snapshots s WHERE s.snapshot_id=${snapshotId}
          AND s.pipeline_mode=r.mode AND COALESCE(to_jsonb(s)->>'publication_status','completed')='completed')
        AND (SELECT count(*) FROM snapshot_candidates WHERE snapshot_id=${snapshotId})=${expectedCount}
        AND (SELECT count(*) FROM keywords k JOIN snapshot_candidates c
             ON k.snapshot_id=c.snapshot_id AND k.keyword_id=c.keyword_normalized
             WHERE k.snapshot_id=${snapshotId})=${expectedCount}
      RETURNING 1
    ) SELECT 1 / count(*)::int AS verified FROM finished`);
  }
  // 기본 그래프를 조회하지 못할 때 쓰는 일별 자료도 같은 시점에 공개한다.
  // 자정 직전에 시작해 다음 날 끝난 회차를 위해 DB의 생성일을 기준으로 삼는다.
  queries.push(writeKeywordDailyStats(0));
  const results = await sql.transaction(queries, { isolationLevel: "ReadCommitted" });
  if (guarded && results.at(run ? -3 : -2)?.length !== 1) throw new Error("Snapshot completion count mismatch");
  return dateHealth;
}

// ─── Keyword queries ──────────────────────────────────────────────────────────

export async function getTopKeywords(
  snapshotId: string,
  limit = 10,
): Promise<Keyword[]> {
  return (await sql`
    SELECT * FROM keywords
    WHERE snapshot_id = ${snapshotId}
    ORDER BY rank ASC
    LIMIT ${limit}
  `) as Keyword[];
}

/** Only the app's ranking response needs the evidence set. One indexed read, no external requests. */
export async function getTopKeywordsWithEvidence(
  snapshotId: string, limit: number,
): Promise<(Keyword & { evidence_urls: string[] })[]> {
  return (await sql`
    SELECT k.*, (
      SELECT COALESCE(json_agg(s.url), '[]'::json) FROM sources s
      WHERE s.snapshot_id = k.snapshot_id AND s.keyword_id = k.keyword_id
    ) AS evidence_urls
    FROM keywords k
    WHERE k.snapshot_id = ${snapshotId}
    ORDER BY k.rank ASC LIMIT ${limit}
  `) as (Keyword & { evidence_urls: string[] })[];
}

export async function getHotKeywords(
  lifecycleDays: number,
  limit = 10,
  topRankLimit = 10,
  mode?: PipelineMode,
): Promise<HotKeyword[]> {
  if (mode) {
    return (await sql`
      WITH active_keyword_ids AS (
        SELECT k.keyword_id, MAX(s.created_at) + (${lifecycleDays} * INTERVAL '1 day') AS hot_expires_at_utc
        FROM keywords k
        JOIN snapshots s ON s.snapshot_id = k.snapshot_id
        WHERE k.rank <= ${topRankLimit}
          AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed' AND s.pipeline_mode = ${mode}
          AND s.created_at > NOW() - (${lifecycleDays} * INTERVAL '1 day')
        GROUP BY k.keyword_id
      ),
      latest_keywords AS (
        SELECT DISTINCT ON (k.keyword_id)
          k.*,
          a.hot_expires_at_utc, s.updated_at_utc AS snapshot_updated_at_utc
        FROM keywords k
        JOIN snapshots s ON s.snapshot_id = k.snapshot_id
        JOIN active_keyword_ids a ON a.keyword_id = k.keyword_id
        WHERE COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed' AND s.pipeline_mode = ${mode}
        ORDER BY k.keyword_id,
          (CASE WHEN k.summary_short IS NOT NULL AND k.summary_short != '' THEN 0 ELSE 1 END),
          s.created_at DESC, k.snapshot_id DESC
      )
      SELECT
        lk.*,
        COALESCE(vc.view_count, 0)::int AS view_count,
        vc.last_viewed_at
      FROM latest_keywords lk
      LEFT JOIN keyword_view_counts vc ON vc.keyword_id = lk.keyword_id
      ORDER BY
        COALESCE(vc.view_count, 0) DESC,
        vc.last_viewed_at DESC NULLS LAST,
        lk.rank ASC, lk.snapshot_updated_at_utc DESC, lk.keyword_id ASC
      LIMIT ${limit}
    `) as HotKeyword[];
  }

  return (await sql`
    WITH active_keyword_ids AS (
      SELECT k.keyword_id, MAX(s.created_at) + (${lifecycleDays} * INTERVAL '1 day') AS hot_expires_at_utc
      FROM keywords k
      JOIN snapshots s ON s.snapshot_id = k.snapshot_id
      WHERE k.rank <= ${topRankLimit}
        AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed' AND s.created_at > NOW() - (${lifecycleDays} * INTERVAL '1 day')
      GROUP BY k.keyword_id
    ),
    latest_keywords AS (
      SELECT DISTINCT ON (k.keyword_id)
        k.*,
        a.hot_expires_at_utc, s.updated_at_utc AS snapshot_updated_at_utc
      FROM keywords k
      JOIN snapshots s ON s.snapshot_id = k.snapshot_id
      JOIN active_keyword_ids a ON a.keyword_id = k.keyword_id
      WHERE COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
      ORDER BY k.keyword_id,
        (CASE WHEN k.summary_short IS NOT NULL AND k.summary_short != '' THEN 0 ELSE 1 END),
        s.created_at DESC, k.snapshot_id DESC
    )
    SELECT
      lk.*,
      COALESCE(vc.view_count, 0)::int AS view_count,
      vc.last_viewed_at
    FROM latest_keywords lk
    LEFT JOIN keyword_view_counts vc ON vc.keyword_id = lk.keyword_id
    ORDER BY
      COALESCE(vc.view_count, 0) DESC,
      vc.last_viewed_at DESC NULLS LAST,
      lk.rank ASC, lk.snapshot_updated_at_utc DESC, lk.keyword_id ASC
    LIMIT ${limit}
  `) as HotKeyword[];
}

type PublicKeyword = Keyword & { snapshot_updated_at_utc: string };

/** 회차 미지정 상세용. 제목만 남은 순위가 설명을 가리지 않게 한다.
 * 같은 ID가 다른 이름으로 재사용됐을 때는 과거의 다른 제품으로 넘어가지 않는다. */
async function getRecentHotKeyword(keywordId: string): Promise<PublicKeyword | null> {
  const rows = (await sql`
    WITH recent AS (
      SELECT k.*, s.updated_at_utc AS snapshot_updated_at_utc, s.created_at AS published_at
      FROM snapshots s JOIN keywords k ON k.snapshot_id = s.snapshot_id
      WHERE k.keyword_id = ${keywordId}
        AND s.pipeline_mode = 'realtime'
        AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
        AND s.created_at > NOW() - (${keywordViewLifecycleDays()} * INTERVAL '1 day')
        AND s.created_at <= NOW()
    )
    SELECT k.* FROM recent k
    WHERE k.summary_short ~ '[^[:space:]]'
      AND LOWER(BTRIM(k.keyword)) = (
        SELECT LOWER(BTRIM(keyword)) FROM recent ORDER BY published_at DESC, snapshot_id DESC LIMIT 1
      )
      AND (k.rank BETWEEN 1 AND 10 OR k.snapshot_id = (
        SELECT s.snapshot_id FROM snapshots s
        WHERE s.pipeline_mode = 'realtime' AND s.created_at <= NOW()
          AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
          AND EXISTS (SELECT 1 FROM keywords x WHERE x.snapshot_id = s.snapshot_id)
        ORDER BY s.created_at DESC, s.snapshot_id DESC LIMIT 1
      ))
    ORDER BY k.published_at DESC, k.snapshot_id DESC LIMIT 1
  `) as PublicKeyword[];
  return rows[0] ?? null;
}

export async function getKeywordById(
  keywordId: string,
  snapshotId: string,
): Promise<Keyword | null> {
  const rows = (await sql`
    SELECT * FROM keywords
    WHERE keyword_id = ${keywordId} AND snapshot_id = ${snapshotId}
  `) as Keyword[];
  return rows[0] ?? null;
}

/** 공유·목록 링크의 회차를 보존한다. 예전 영구 링크만 요약이 있는 최근 회차를 선택한다. */
export async function getPublicKeywordForPage(
  keywordId: string,
  snapshotId: string | null,
): Promise<PublicKeyword | null> {
  if (snapshotId === null) return getRecentHotKeyword(keywordId);
  const rows = (await sql`
    SELECT k.*, s.updated_at_utc AS snapshot_updated_at_utc FROM keywords k
    JOIN snapshots s ON k.snapshot_id = s.snapshot_id
    WHERE k.keyword_id = ${keywordId}
      AND k.snapshot_id = ${snapshotId}
      AND s.pipeline_mode = 'realtime'
      AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
    LIMIT 1
  `) as PublicKeyword[];
  return rows[0] ?? null;
}

function detectAliasLang(alias: string): "ko" | "en" {
  if (/[\uAC00-\uD7AF\u3130-\u318F\u1100-\u11FF]/.test(alias)) return "ko";
  return "en";
}

/** 최근 회차에 쓰인 이름과 이름표. 오늘 키워드를 지난 회차의 같은 소식과 잇는 데 쓴다. */
export async function getRecentKeywordNames(
  days: number,
): Promise<KeywordNameRecord[]> {
  return (await sql`
    SELECT k.keyword_id, k.keyword, MAX(k.created_at) AS last_seen_at,
      (
        SELECT jsonb_agg(ka.alias)
        FROM keyword_aliases ka
        WHERE ka.canonical_keyword_id = k.keyword_id
          AND EXISTS (
            SELECT 1 FROM keyword_aliases owner
            WHERE owner.canonical_keyword_id = replace(ka.alias, ' ', '_') AND owner.alias = ka.alias
          )
      ) AS registered_names
    FROM keywords k
    JOIN snapshots s ON s.snapshot_id = k.snapshot_id
    WHERE k.created_at >= NOW() - make_interval(days => ${days}::int)
      AND s.pipeline_mode = 'realtime'
      AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
    GROUP BY k.keyword_id, k.keyword
  `) as KeywordNameRecord[];
}

/** 최근 N개 스냅샷에서 각 keywordId의 rank를 조회 (cross-snapshot trending용) */
export async function getRankHistory(
  snapshotIds: string[],
  keywordIds: string[],
): Promise<Map<string, number[]>> {
  if (snapshotIds.length === 0 || keywordIds.length === 0) return new Map();

  const rows = (await sql`
    SELECT k.keyword_id, k.snapshot_id, k.rank
    FROM keywords k
    JOIN snapshots s ON s.snapshot_id = k.snapshot_id
    WHERE k.keyword_id = ANY(${keywordIds})
      AND k.snapshot_id = ANY(${snapshotIds})
    ORDER BY s.created_at DESC, k.rank ASC
  `) as { keyword_id: string; snapshot_id: string; rank: number }[];

  const result = new Map<string, number[]>();

  for (const row of rows) {
    if (!result.has(row.keyword_id)) {
      result.set(row.keyword_id, []);
    }
    result.get(row.keyword_id)!.push(row.rank);
  }

  return result;
}

// ─── Source queries ───────────────────────────────────────────────────────────

export function normalizeStoredSourceDate(source: Source): Source {
  return { ...source, image_url: articleImage(source.image_url), published_at_utc: knownPublicationTime(source.published_at_utc, source.created_at) };
}

export async function getSourcesByKeyword(
  snapshotId: string,
  keywordId: string,
): Promise<Source[]> {
  const rows = (await sql`
    SELECT * FROM sources
    WHERE snapshot_id = ${snapshotId} AND keyword_id = ${keywordId}
    ORDER BY
      type,
      CASE
        WHEN LOWER(COALESCE(domain, '')) = 'naver.com'
          OR LOWER(COALESCE(domain, '')) LIKE '%.naver.com'
          OR LOWER(COALESCE(domain, '')) LIKE '%.kr'
          OR COALESCE(title, '') ~ '[가-힣]'
          OR COALESCE(snippet, '') ~ '[가-힣]'
        THEN 0
        ELSE 1
      END,
      id ASC
  `) as Source[];
  return rows.filter(row => isArticleLink(row.url)).map(normalizeStoredSourceDate);
}

function writeKeywordDailyStats(aggregateDays: number) {
  return sql`
    WITH daily AS (
      SELECT
        (s.created_at AT TIME ZONE 'UTC')::date AS stat_date,
        k.keyword_id,
        COALESCE(
          NULLIF(
            (ARRAY_AGG(NULLIF(k.keyword_ko, '') ORDER BY s.created_at DESC))[1],
            ''
          ),
          (ARRAY_AGG(k.keyword ORDER BY s.created_at DESC))[1]
        ) AS keyword_ko,
        COALESCE(
          NULLIF(
            (ARRAY_AGG(NULLIF(k.keyword_en, '') ORDER BY s.created_at DESC))[1],
            ''
          ),
          (ARRAY_AGG(k.keyword ORDER BY s.created_at DESC))[1]
        ) AS keyword_en,
        (ARRAY_AGG(k.primary_type ORDER BY s.created_at DESC))[1] AS primary_type,
        COUNT(DISTINCT k.snapshot_id)::int AS snapshot_count,
        COUNT(*)::int AS appearance_count,
        MIN(k.rank)::int AS best_rank,
        AVG(k.rank)::float8 AS avg_rank,
        AVG(k.score)::float8 AS avg_score,
        MAX(s.updated_at_utc) AS last_seen_at_utc
      FROM keywords k
      JOIN snapshots s ON s.snapshot_id = k.snapshot_id
      WHERE s.created_at >= (DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
                              - (${aggregateDays} * INTERVAL '1 day')
        AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
      GROUP BY 1, 2
    )
    INSERT INTO keyword_daily_stats (
      stat_date, keyword_id, keyword_ko, keyword_en, primary_type,
      snapshot_count, appearance_count, best_rank, avg_rank, avg_score,
      last_seen_at_utc, updated_at
    )
    SELECT
      stat_date, keyword_id, keyword_ko, keyword_en, primary_type,
      snapshot_count, appearance_count, best_rank, avg_rank, avg_score,
      last_seen_at_utc, NOW()
    FROM daily
    ORDER BY stat_date, keyword_id
    ON CONFLICT (stat_date, keyword_id) DO UPDATE
    SET keyword_ko = EXCLUDED.keyword_ko,
        keyword_en = EXCLUDED.keyword_en,
        primary_type = EXCLUDED.primary_type,
        snapshot_count = EXCLUDED.snapshot_count,
        appearance_count = EXCLUDED.appearance_count,
        best_rank = EXCLUDED.best_rank,
        avg_rank = EXCLUDED.avg_rank,
        avg_score = EXCLUDED.avg_score,
        last_seen_at_utc = EXCLUDED.last_seen_at_utc,
        updated_at = NOW()
    -- 보관 기간 경계에서 일부 원본이 이미 삭제된 날은 완전한 기존 집계를 보존한다.
    WHERE keyword_daily_stats.snapshot_count <= EXCLUDED.snapshot_count
    RETURNING stat_date
  `;
}

export async function upsertKeywordDailyStats(aggregateDays: number): Promise<number> {
  const rows = await writeKeywordDailyStats(aggregateDays);
  return rows.length;
}

export async function deleteDailyKeywordStatsOlderThan(
  aggregateDays: number,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM keyword_daily_stats
    WHERE stat_date < (NOW() - (${aggregateDays} * INTERVAL '1 day'))::date
    RETURNING stat_date
  `) as { stat_date: string }[];

  return rows.length;
}

export async function getKeywordSparkline(
  keywordId: string,
  days = 7,
): Promise<number[]> {
  if (process.env.KEYWORD_SPARKLINE_FROM_SNAPSHOTS_ENABLED !== "0") {
    try {
      const series = await getKeywordSparklines([keywordId], days);
      return series.get(keywordId) ?? [];
    } catch {
      console.warn("[sparkline] snapshot history unavailable; using daily statistics");
    }
  }
  try {
    const series = await loadKeywordSparklines([keywordId], async (range) => {
      const [, rows] = await sql.transaction([
        sql`SET LOCAL statement_timeout = '500ms'`,
        sql`
          SELECT keyword_id, TO_CHAR(stat_date, 'YYYY-MM-DD') AS stat_date, appearance_count
          FROM keyword_daily_stats
          WHERE keyword_id = ${keywordId}
            AND stat_date >= ${range.startInclusive.slice(0, 10)}::date
            AND stat_date < ${range.endExclusive.slice(0, 10)}::date
        `,
      ], { readOnly: true, fetchOptions: { signal: AbortSignal.timeout(1_000) } });
      return rows as KeywordDailyCount[];
    }, days);
    return series.get(keywordId) ?? [];
  } catch {
    // A history lookup failure must not hide the rest of the keyword detail.
    console.warn("[sparkline] daily statistics unavailable");
    return [];
  }
}

export async function getKeywordSparklines(
  keywordIds: readonly string[],
  days = 7,
): Promise<Map<string, number[]>> {
  // Keep the optional chart within a bounded read. The recent window fits the detailed retention period.
  return loadKeywordSparklines(keywordIds, async (range) => {
    const [, rows] = await sql.transaction([
      sql`SET LOCAL statement_timeout = '1000ms'`,
      sql`
        SELECT k.keyword_id,
          TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS stat_date,
          COUNT(*)::int AS appearance_count
        FROM snapshots s
        JOIN keywords k ON k.snapshot_id = s.snapshot_id
        WHERE k.keyword_id = ANY(${range.keywordIds}::text[])
          AND (${!snapshotPublicationReadsEnabled()}::boolean OR COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed')
          AND s.created_at >= ${range.startInclusive}::timestamptz
          AND s.created_at < ${range.endExclusive}::timestamptz
        GROUP BY k.keyword_id, stat_date
      `,
    ], { readOnly: true, fetchOptions: { signal: AbortSignal.timeout(1_500) } });
    return rows as KeywordDailyCount[];
  }, days);
}

export async function deleteSourcesOlderThan(
  detailedDays: number,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM sources src
    USING snapshots s
    WHERE src.snapshot_id = s.snapshot_id
      AND s.created_at < NOW() - (${detailedDays} * INTERVAL '1 day')
    RETURNING src.id
  `) as { id: number }[];

  return rows.length;
}

export { expireNaverSources as deleteNaverSourcesOlderThan };

export async function deleteKeywordsOlderThan(
  detailedDays: number,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM keywords k
    USING snapshots s
    WHERE k.snapshot_id = s.snapshot_id
      AND s.created_at < NOW() - (${detailedDays} * INTERVAL '1 day')
    RETURNING k.keyword_id
  `) as { keyword_id: string }[];

  return rows.length;
}

export async function deleteSnapshotsOlderThan(
  detailedDays: number,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM snapshots s
    WHERE s.created_at < NOW() - (${detailedDays} * INTERVAL '1 day')
    RETURNING s.snapshot_id
  `) as { snapshot_id: string }[];

  return rows.length;
}

export async function deleteOrphanKeywordAliases(): Promise<number> {
  const rows = (await sql`
    DELETE FROM keyword_aliases ka
    WHERE NOT EXISTS (
      SELECT 1
      FROM keywords k
      WHERE k.keyword_id = ka.canonical_keyword_id
    )
    RETURNING ka.canonical_keyword_id
  `) as { canonical_keyword_id: string }[];

  return rows.length;
}

export async function deleteKeywordViewCountsOutsideLifecycle(
  lifecycleDays: number,
  topRankLimit = 10,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM keyword_view_counts vc
    WHERE NOT EXISTS (
      SELECT 1
      FROM keywords k
      JOIN snapshots s ON s.snapshot_id = k.snapshot_id
      WHERE k.keyword_id = vc.keyword_id
        AND k.rank <= ${topRankLimit}
        AND s.created_at >= NOW() - (${lifecycleDays} * INTERVAL '1 day')
    )
    RETURNING vc.keyword_id
  `) as { keyword_id: string }[];

  return rows.length;
}

export async function deleteKeywordViewEventsOlderThan(
  lifecycleDays: number,
): Promise<number> {
  const rows = (await sql`
    DELETE FROM keyword_view_events
    WHERE created_at < NOW() - (${lifecycleDays} * INTERVAL '1 day')
    RETURNING keyword_id
  `) as { keyword_id: string }[];
  return rows.length;
}

export async function deleteYoutubeVideosOlderThan(
  youtubeDays: number,
): Promise<number> {
  // YouTube Data API 이용 정책상 응답 데이터 캐싱은 30일로 제한된다.
  // manual_youtube_links(관리자 수동 등록)는 별도 테이블이라 영향받지 않는다.
  const rows = (await sql`
    DELETE FROM youtube_videos
    WHERE published_at < NOW() - (${youtubeDays} * INTERVAL '1 day')
    RETURNING id
  `) as { id: number }[];

  return rows.length;
}

export interface DeletedExpertPick {
  id: number;
  image_url: string;
}

// image_url을 같이 반환하는 이유: 호출부(retention.ts)가 행을 지운 뒤
// 같은 이미지를 Vercel Blob에서도 지워야 하기 때문 — DB 삭제와 Blob 삭제는
// 원자적일 수 없으므로, 먼저 행을 지우고 반환된 URL로 Blob을 정리한다
// (반대 순서면 DB 삭제가 실패했을 때 이미지만 먼저 사라지는 게 더 위험하다).
export async function deleteExpertPicksOlderThan(
  days: number,
): Promise<DeletedExpertPick[]> {
  // C1과 같은 이유로 author_type='editor'로 좁힌다. 좁히지 않으면 이 보존
  // 정책이 사용자 게시글까지 물리 삭제하는데, post_reports/moderation_log가
  // expert_picks(id)를 FK로 참조하므로 신고 이력이 있는 오래된 사용자 글을
  // 만나는 순간 FK 위반으로 retention 크론 전체가 실패한다.
  const rows = (await sql`
    DELETE FROM expert_picks
    WHERE created_at < NOW() - (${days} * INTERVAL '1 day')
      AND author_type = 'editor'
    RETURNING id, image_url
  `) as DeletedExpertPick[];

  return rows;
}

export async function applyRetentionPolicy(
  detailedDays: number,
  aggregateDays: number,
  keywordViewLifecycleDays: number,
  naverSourceDays: number,
  youtubeVideoDays: number,
): Promise<RetentionCounts> {
  const aggregatedRows = await upsertKeywordDailyStats(aggregateDays);
  const deletedDailyStats =
    await deleteDailyKeywordStatsOlderThan(aggregateDays);
  const deletedSources = await deleteSourcesOlderThan(detailedDays);
  const deletedNaverSources = await expireNaverSources(naverSourceDays);
  const deletedKeywords = await deleteKeywordsOlderThan(detailedDays);
  const deletedSnapshots = await deleteSnapshotsOlderThan(detailedDays);
  const deletedKeywordAliases = await deleteOrphanKeywordAliases();
  const deletedKeywordViewCounts =
    await deleteKeywordViewCountsOutsideLifecycle(keywordViewLifecycleDays);
  const deletedKeywordViewEvents =
    await deleteKeywordViewEventsOlderThan(keywordViewLifecycleDays);
  const deletedYoutubeVideos =
    await deleteYoutubeVideosOlderThan(youtubeVideoDays);

  return {
    aggregatedRows,
    deletedDailyStats,
    deletedSources,
    deletedNaverSources,
    deletedKeywords,
    deletedSnapshots,
    deletedKeywordAliases,
    deletedKeywordViewCounts,
    deletedKeywordViewEvents,
    deletedYoutubeVideos,
  };
}

// ─── Search queries ───────────────────────────────────────────────────────────

export async function searchKeywordsByText(
  query: string,
  snapshotId: string,
  limit = 5,
): Promise<Keyword[]> {
  const pattern = literalSearchPattern(query);
  const rows = (await sql`
    SELECT k.*,
      (
        SELECT jsonb_agg(ka.alias)
        FROM keyword_aliases ka
        WHERE ka.canonical_keyword_id = k.keyword_id
          AND EXISTS (
            SELECT 1 FROM keyword_aliases owner
            WHERE owner.canonical_keyword_id = replace(ka.alias, ' ', '_') AND owner.alias = ka.alias
          )
      ) AS registered_names
    FROM keywords k
    WHERE k.snapshot_id = ${snapshotId}
      AND (
        k.keyword ILIKE ${pattern} OR k.keyword_ko ILIKE ${pattern} OR k.keyword_en ILIKE ${pattern}
        OR EXISTS (
          SELECT 1 FROM keyword_aliases a
          WHERE a.canonical_keyword_id = k.keyword_id AND a.alias ILIKE ${pattern}
        )
      )
    ORDER BY k.rank ASC
    LIMIT ${Math.max(20, limit)}
  `) as (Keyword & { registered_names: string[] | null })[];
  return rows.filter(row => acceptsAliasMatch(row, query)).slice(0, limit)
    .map(({ registered_names: _names, ...keyword }) => keyword);
}

/**
 * 개인정보/Data Safety 정책: 검색어 자체를 저장하지 않고 요청 수만 일 단위로 집계한다.
 */
export async function incrementSearchRequestCount(): Promise<void> {
  await sql`
    INSERT INTO search_daily_metrics (metric_date, request_count, updated_at)
    VALUES (CURRENT_DATE, 1, NOW())
    ON CONFLICT (metric_date) DO UPDATE
    SET request_count = search_daily_metrics.request_count + 1,
        updated_at = NOW()
  `;
}

/** 조회 자격 확인, 시간대 내 중복 방지, 누적 증가를 한 문장으로 커밋한다.
 * 증가가 실패한 경우에도 재시도할 수 있도록 이벤트만 따로 남기지 않는다.
 */
export async function recordKeywordViews(
  ids: readonly string[],
  viewerHash: string | null,
  bucket: Date,
): Promise<{ keyword_id: string; counted: boolean }[]> {
  if (ids.length === 0) return [];
  return (await sql`
    WITH requested AS (
      SELECT keyword_id, MIN(position) AS ordinal
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS input(keyword_id, position)
      GROUP BY keyword_id
    ), valid AS (
      SELECT r.* FROM requested r WHERE EXISTS (
        SELECT 1 FROM keywords k JOIN snapshots s USING (snapshot_id)
        WHERE k.keyword_id = r.keyword_id AND s.pipeline_mode = 'realtime'
          AND COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed'
      )
    ), claimed AS (
      INSERT INTO keyword_view_events (keyword_id, viewer_hash, bucket_start)
      SELECT keyword_id, ${viewerHash}::text, ${bucket.toISOString()}::timestamptz
      FROM valid WHERE ${viewerHash}::text IS NOT NULL
      ORDER BY keyword_id
      ON CONFLICT (keyword_id, viewer_hash, bucket_start) DO NOTHING
      RETURNING keyword_id
    ), counted AS (
      INSERT INTO keyword_view_counts (keyword_id, view_count, last_viewed_at, created_at, updated_at)
      SELECT keyword_id, 1, NOW(), NOW(), NOW() FROM claimed ORDER BY keyword_id
      ON CONFLICT (keyword_id) DO UPDATE
      SET view_count = keyword_view_counts.view_count + 1,
          last_viewed_at = GREATEST(keyword_view_counts.last_viewed_at, EXCLUDED.last_viewed_at),
          updated_at = GREATEST(keyword_view_counts.updated_at, EXCLUDED.updated_at)
      RETURNING keyword_id
    )
    SELECT v.keyword_id, c.keyword_id IS NOT NULL AS counted
    FROM valid v LEFT JOIN counted c USING (keyword_id)
    ORDER BY v.ordinal
  `) as { keyword_id: string; counted: boolean }[];
}

// ─── Snapshot candidates (ranking simulator) ─────────────────────────────────

export interface SnapshotCandidate {
  snapshot_id: string;
  keyword: string;
  keyword_normalized: string;
  score_recency: number;
  score_frequency: number;
  score_authority: number;
  score_velocity: number;
  score_engagement: number;
  score_internal: number;
  total_score: number;
  source_count: number;
  top_source_title: string | null;
  top_source_domain: string | null;
  is_manual: boolean;
  policy_delta: number;
  stability_delta: number;
  manual_delta: number;
  family_key: string | null;
  family_label: string | null;
  family_source: string | null;
  keyword_kind: string | null;
  version_kind: string | null;
  internal_reason: string | null;
}

/** 부모와 같은 트랜잭션에서 후속 문장으로 실행한다. 단 하나의 후보라도 실패하면 공개하지 않는다. */
function writeSnapshotCandidates(
  snapshotId: string,
  candidates: readonly Omit<SnapshotCandidate, "snapshot_id">[],
) {
  return sql`
    INSERT INTO snapshot_candidates (
      snapshot_id, keyword, keyword_normalized,
      score_recency, score_frequency, score_authority, score_velocity, score_engagement, score_internal,
      total_score, source_count, top_source_title, top_source_domain, is_manual,
      policy_delta, stability_delta, manual_delta, family_key, family_label, family_source,
      keyword_kind, version_kind, internal_reason
    )
    SELECT ${snapshotId}, keyword, keyword_normalized,
      score_recency, score_frequency, score_authority, score_velocity, score_engagement, score_internal,
      total_score, source_count, top_source_title, top_source_domain, is_manual,
      policy_delta, stability_delta, manual_delta, family_key, family_label, family_source,
      keyword_kind, version_kind, internal_reason
    FROM jsonb_populate_recordset(NULL::snapshot_candidates, ${JSON.stringify(candidates)}::jsonb)
  `;
}

export interface RankingSnapshot {
  snapshot_id: string;
  created_at: string;
  updated_at_utc: string;
  keywordCount: number;
  candidateCount: number;
  matchedCount: number;
  complete: boolean;
}

/** 개수만 같고 다른 후보가 저장된 경우도 제외한다. 최근 목록은 쿼리 한 번에 확인한다. */
export async function getRankingSnapshots(requestedId: string | null = null): Promise<RankingSnapshot[]> {
  const rows = await sql`
    WITH eligible AS (
      SELECT s.snapshot_id, s.created_at, s.updated_at_utc
      FROM snapshots s
      WHERE s.pipeline_mode = 'realtime'
        AND (${!snapshotPublicationReadsEnabled()}::boolean OR
              COALESCE(to_jsonb(s)->>'publication_status', 'completed') = 'completed')
    ), selected AS (
      (SELECT * FROM eligible ORDER BY created_at DESC LIMIT 10)
      UNION
      SELECT * FROM eligible WHERE snapshot_id = ${requestedId}
    )
    SELECT s.*,
      (SELECT count(*)::int FROM keywords k WHERE k.snapshot_id = s.snapshot_id) AS "keywordCount",
      (SELECT count(*)::int FROM snapshot_candidates c WHERE c.snapshot_id = s.snapshot_id) AS "candidateCount",
      (SELECT count(*)::int FROM keywords k
         JOIN snapshot_candidates c ON c.snapshot_id = k.snapshot_id AND c.keyword_normalized = k.keyword_id
         WHERE k.snapshot_id = s.snapshot_id) AS "matchedCount"
    FROM selected s ORDER BY created_at DESC
  ` as Omit<RankingSnapshot, "complete">[];
  return rows.map((s) => ({
    ...s,
    complete: s.keywordCount > 0 && s.keywordCount === s.candidateCount && s.keywordCount === s.matchedCount,
  }));
}

export async function getSnapshotCandidates(
  snapshotId: string,
): Promise<SnapshotCandidate[]> {
  return (await sql`
    SELECT * FROM snapshot_candidates
    WHERE snapshot_id = ${snapshotId}
    ORDER BY total_score DESC
  `) as SnapshotCandidate[];
}

// ─── Ranking weights (ranking simulator) ─────────────────────────────────────

export interface RankingWeights {
  w_recency: number;
  w_frequency: number;
  w_authority: number;
  w_velocity: number;
  w_engagement: number;
  w_internal: number;
  updated_at: string;
}

export async function getRankingWeights(): Promise<RankingWeights> {
  const rows = (await sql`
    SELECT * FROM ranking_weights WHERE id = 1
  `) as RankingWeights[];

  if (rows[0]) return rows[0];

  // 테이블이 비어있으면 기본값 INSERT 후 반환
  await sql`INSERT INTO ranking_weights (id) VALUES (1) ON CONFLICT DO NOTHING`;
  const fallback = (await sql`
    SELECT * FROM ranking_weights WHERE id = 1
  `) as RankingWeights[];
  return (
    fallback[0] ?? {
      w_recency: 0.28,
      w_frequency: 0.12,
      w_authority: 0.08,
      w_velocity: 0.3,
      w_engagement: 0.22,
      w_internal: 0.0,
      updated_at: new Date().toISOString(),
    }
  );
}

export async function upsertRankingWeights(weights: {
  w_recency: number;
  w_frequency: number;
  w_authority: number;
  w_velocity: number;
  w_engagement: number;
  w_internal: number;
}): Promise<RankingWeights> {
  const rows = (await sql`
    INSERT INTO ranking_weights (id, w_recency, w_frequency, w_authority, w_velocity, w_engagement, w_internal, updated_at)
    VALUES (1, ${weights.w_recency}, ${weights.w_frequency}, ${weights.w_authority}, ${weights.w_velocity}, ${weights.w_engagement}, ${weights.w_internal}, NOW())
    ON CONFLICT (id) DO UPDATE
    SET w_recency = EXCLUDED.w_recency,
        w_frequency = EXCLUDED.w_frequency,
        w_authority = EXCLUDED.w_authority,
        w_velocity = EXCLUDED.w_velocity,
        w_engagement = EXCLUDED.w_engagement,
        w_internal = EXCLUDED.w_internal,
        updated_at = NOW()
    RETURNING *
  `) as RankingWeights[];

  return rows[0];
}

// ─── YouTube Recommend queries ──────────────────────────────────────────────

export interface YouTubeVideo {
  id: number;
  video_id: string;
  channel_id: string;
  channel_name: string;
  title: string;
  thumbnail_url: string;
  video_url: string;
  published_at: string;
  view_count: number | null;
  like_count: number | null;
  duration_seconds: number | null;
  video_type: YouTubeVideoType;
}

export async function getRecentYoutubeVideos(
  limit = 20,
  filter: YouTubeVideoFilter = "longform",
): Promise<YouTubeVideo[]> {
  if (filter === "shorts") {
    const rows = await sql`
      SELECT id, video_id, channel_id, channel_name, title, thumbnail_url, video_url,
             published_at, view_count, like_count, duration_seconds, video_type
      FROM youtube_videos
      WHERE video_type = 'shorts'
      ORDER BY published_at DESC
      LIMIT ${limit}
    `;
    return rows as YouTubeVideo[];
  }

  if (filter === "all") {
    const rows = await sql`
      SELECT id, video_id, channel_id, channel_name, title, thumbnail_url, video_url,
             published_at, view_count, like_count, duration_seconds, video_type
      FROM youtube_videos
      ORDER BY published_at DESC
      LIMIT ${limit}
    `;
    return rows as YouTubeVideo[];
  }

  const rows = await sql`
    SELECT id, video_id, channel_id, channel_name, title, thumbnail_url, video_url,
           published_at, view_count, like_count, duration_seconds, video_type
    FROM youtube_videos
    WHERE video_type IN ('longform', 'unknown')
    ORDER BY published_at DESC
    LIMIT ${limit}
  `;
  return rows as YouTubeVideo[];
}

export async function getYoutubeVideoByVideoId(
  videoId: string,
): Promise<YouTubeVideo | null> {
  const normalized = videoId.trim();
  if (!normalized) return null;

  const rows = await sql`
    SELECT id, video_id, channel_id, channel_name, title, thumbnail_url, video_url,
           published_at, view_count, like_count, duration_seconds, video_type
    FROM youtube_videos
    WHERE video_id = ${normalized}
    LIMIT 1
  `;

  return (rows as YouTubeVideo[])[0] ?? null;
}

// ─── Promo content queries ───────────────────────────────────────────────────

export interface PromoContent {
  id: number;
  slug: string;
  tag: string;
  tag_color: string;
  title_ko: string;
  title_en: string;
  subtitle_ko: string;
  subtitle_en: string;
  body_ko: string;
  body_en: string;
  image_url: string;
  gradient_from: string;
  gradient_to: string;
  icon_name: string;
  link_url: string;
  sort_order: number;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export async function listPromoContents(
  enabledOnly = false,
): Promise<PromoContent[]> {
  const rows = enabledOnly
    ? await sql`
        SELECT * FROM promo_contents
        WHERE enabled = TRUE
        ORDER BY sort_order ASC, id ASC
      `
    : await sql`
        SELECT * FROM promo_contents
        ORDER BY sort_order ASC, id ASC
      `;
  return rows as PromoContent[];
}

export async function getPromoMaxUpdatedAt(): Promise<string | null> {
  const rows = await sql`
    SELECT MAX(updated_at) AS max_updated_at
    FROM promo_contents
    WHERE enabled = TRUE
  `;
  return (
    (rows as { max_updated_at: string | null }[])[0]?.max_updated_at ?? null
  );
}

export async function insertPromoContent(input: {
  slug: string;
  tag: string;
  tagColor: string;
  titleKo: string;
  titleEn: string;
  subtitleKo: string;
  subtitleEn: string;
  bodyKo: string;
  bodyEn: string;
  imageUrl: string;
  gradientFrom: string;
  gradientTo: string;
  iconName: string;
  linkUrl: string;
  sortOrder: number;
}): Promise<PromoContent> {
  const rows = await sql`
    INSERT INTO promo_contents (
      slug, tag, tag_color,
      title_ko, title_en, subtitle_ko, subtitle_en,
      body_ko, body_en, image_url,
      gradient_from, gradient_to, icon_name, link_url,
      sort_order
    ) VALUES (
      ${input.slug}, ${input.tag}, ${input.tagColor},
      ${input.titleKo}, ${input.titleEn}, ${input.subtitleKo}, ${input.subtitleEn},
      ${input.bodyKo}, ${input.bodyEn}, ${input.imageUrl},
      ${input.gradientFrom}, ${input.gradientTo}, ${input.iconName}, ${input.linkUrl},
      ${input.sortOrder}
    )
    RETURNING *
  `;
  return (rows as PromoContent[])[0];
}

export async function updatePromoContent(
  id: number,
  input: {
    slug?: string;
    tag?: string;
    tagColor?: string;
    titleKo?: string;
    titleEn?: string;
    subtitleKo?: string;
    subtitleEn?: string;
    bodyKo?: string;
    bodyEn?: string;
    imageUrl?: string;
    gradientFrom?: string;
    gradientTo?: string;
    iconName?: string;
    linkUrl?: string;
    sortOrder?: number;
    enabled?: boolean;
  },
): Promise<PromoContent | null> {
  const rows = await sql`
    UPDATE promo_contents SET
      slug          = COALESCE(${input.slug ?? null}, slug),
      tag           = COALESCE(${input.tag ?? null}, tag),
      tag_color     = COALESCE(${input.tagColor ?? null}, tag_color),
      title_ko      = COALESCE(${input.titleKo ?? null}, title_ko),
      title_en      = COALESCE(${input.titleEn ?? null}, title_en),
      subtitle_ko   = COALESCE(${input.subtitleKo ?? null}, subtitle_ko),
      subtitle_en   = COALESCE(${input.subtitleEn ?? null}, subtitle_en),
      body_ko       = COALESCE(${input.bodyKo ?? null}, body_ko),
      body_en       = COALESCE(${input.bodyEn ?? null}, body_en),
      image_url     = COALESCE(${input.imageUrl ?? null}, image_url),
      gradient_from = COALESCE(${input.gradientFrom ?? null}, gradient_from),
      gradient_to   = COALESCE(${input.gradientTo ?? null}, gradient_to),
      icon_name     = COALESCE(${input.iconName ?? null}, icon_name),
      link_url      = COALESCE(${input.linkUrl ?? null}, link_url),
      sort_order    = COALESCE(${input.sortOrder ?? null}, sort_order),
      enabled       = COALESCE(${input.enabled ?? null}, enabled),
      updated_at    = NOW()
    WHERE id = ${id}
    RETURNING *
  `;
  return (rows as PromoContent[])[0] ?? null;
}

export async function deletePromoContent(id: number): Promise<boolean> {
  const rows = await sql`
    DELETE FROM promo_contents WHERE id = ${id} RETURNING id
  `;
  return (rows as { id: number }[]).length > 0;
}

// ─── Expert picks queries ────────────────────────────────────────────────────

export interface ExpertPick {
  id: number;
  title_ko: string;
  title_en: string;
  body_ko: string;
  body_en: string;
  body_ko_raw: string;
  ai_tuned: boolean;
  image_url: string;
  link_url: string;
  link_domain: string;
  author_label: string;
  sort_order: number;
  enabled: boolean;
  view_count: number;
  last_viewed_at: string;
  created_at: string;
  updated_at: string;
  version: number;
}

// expert_picks 테이블은 2026-08-28 커뮤니티 게시판 확장 이후 편집자 큐레이션
// 글(author_type='editor')과 사용자 게시글(author_type='user')을 함께 담는다.
// 이 파일의 expert-pick 조회 함수들은 전부 "편집자 글" 전용이므로, 어떤 경로로도
// 사용자 글이 전문가픽 피드/상세/관리자 편집 화면에 새어 나오지 않도록
// author_type = 'editor'를 항상 강제한다. 사용자 글은 /api/v1/posts*와
// /api/admin/posts/* 가 따로 담당한다.
//
// limit을 생략하면(관리자 목록 등) 전부 반환한다. 공개 목록은 항상 limit을
// 넘겨 무한정 누적되는 과거 글이 그대로 다 내려가지 않도록 한다.
// enabledOnly=true는 "공개 노출용" 조회를 뜻하므로 enabled 뿐 아니라
// status='visible'(신고/관리자 조치로 숨겨지지 않은 글)까지 함께 요구한다.
// enabledOnly=false(관리자 목록)는 기존 의미 그대로 비활성 행도 보여주되,
// author_type만 editor로 좁힌다.
export async function listExpertPicks(
  enabledOnly = false,
  limit?: number,
): Promise<ExpertPick[]> {
  const rows = enabledOnly
    ? limit
      ? await sql`
          SELECT * FROM expert_picks
          WHERE enabled = TRUE AND author_type = 'editor' AND status = 'visible'
          ORDER BY sort_order DESC, created_at DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT * FROM expert_picks
          WHERE enabled = TRUE AND author_type = 'editor' AND status = 'visible'
          ORDER BY sort_order DESC, created_at DESC
        `
    : limit
      ? await sql`
          SELECT * FROM expert_picks
          WHERE author_type = 'editor'
          ORDER BY sort_order DESC, created_at DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT * FROM expert_picks
          WHERE author_type = 'editor'
          ORDER BY sort_order DESC, created_at DESC
        `;
  return rows as ExpertPick[];
}

// 공개 경로(앱 상세 API, 웹 상세 페이지, generateMetadata, 조회수 집계) 전용.
// 안전한 기본값이 되도록 이 이름이 필터링된 버전을 갖는다 — 필터 없는 조회가
// 필요한 관리자 경로는 getExpertPickByIdForAdmin을 명시적으로 골라야 한다.
export async function getExpertPickById(id: number): Promise<ExpertPick | null> {
  const rows = await sql`
    SELECT * FROM expert_picks
    WHERE id = ${id} AND author_type = 'editor' AND status = 'visible'
  `;
  return (rows as ExpertPick[])[0] ?? null;
}

// 관리자 수정/삭제 경로 전용. status는 걸지 않는다 — 신고로 숨겨진 편집자 글을
// 관리자가 다시 확인하고 되살릴 수 있어야 하기 때문이다. 대신 author_type은
// 반드시 editor로 좁혀서, 관리자가 URL의 숫자 id를 추측해 사용자 글을
// 전문가픽 편집 UI로 수정/삭제하는 경로를 막는다(사용자 글 조치는
// /api/admin/posts/* 모더레이션 큐에서만 이뤄져야 한다).
export async function getExpertPickByIdForAdmin(
  id: number,
): Promise<ExpertPick | null> {
  const rows = await sql`
    SELECT * FROM expert_picks WHERE id = ${id} AND author_type = 'editor'
  `;
  return (rows as ExpertPick[])[0] ?? null;
}

// 비활성 행까지 포함해 MAX(updated_at)을 구한다. enabled = TRUE로 좁히면
// 최신 항목을 비활성화했을 때 최댓값이 과거로 되돌아가 If-Modified-Since가
// 영원히 304를 돌려준다. (행이 완전히 삭제되는 경우는 여전히 남는 한계다.)
// author_type='editor'로는 좁힌다 — 사용자 글 한 건이 갱신됐다고 전문가픽
// 피드의 Last-Modified가 밀려 불필요한 200 응답이 나가지 않도록.
export async function getExpertPickMaxUpdatedAt(): Promise<string | null> {
  const rows = await sql`
    SELECT MAX(updated_at) AS max_updated_at
    FROM expert_picks
    WHERE author_type = 'editor'
  `;
  return (
    (rows as { max_updated_at: string | null }[])[0]?.max_updated_at ?? null
  );
}

export async function insertExpertPick(input: {
  titleKo: string;
  titleEn: string;
  bodyKo: string;
  bodyEn: string;
  bodyKoRaw: string;
  imageUrl: string;
  linkUrl: string;
  linkDomain: string;
  authorLabel: string;
  sortOrder: number;
  aiTuned: boolean;
}): Promise<ExpertPick> {
  const rows = await sql`
    INSERT INTO expert_picks (
      title_ko, title_en, body_ko, body_en, body_ko_raw,
      image_url, link_url, link_domain, author_label, sort_order, ai_tuned
    ) VALUES (
      ${input.titleKo}, ${input.titleEn}, ${input.bodyKo}, ${input.bodyEn}, ${input.bodyKoRaw},
      ${input.imageUrl}, ${input.linkUrl}, ${input.linkDomain}, ${input.authorLabel}, ${input.sortOrder}, ${input.aiTuned}
    )
    RETURNING *
  `;
  return (rows as ExpertPick[])[0];
}

export async function updateExpertPick(
  id: number,
  expectedVersion: number,
  input: {
    titleKo?: string;
    titleEn?: string;
    bodyKo?: string;
    bodyEn?: string;
    aiTuned?: boolean;
    imageUrl?: string;
    linkUrl?: string;
    linkDomain?: string;
    authorLabel?: string;
    sortOrder?: number;
    enabled?: boolean;
  },
): Promise<ExpertPick | "not_found" | "conflict"> {
  const existing = await getExpertPickByIdForAdmin(id);
  if (!existing) return "not_found";

  const rows = await sql`
    UPDATE expert_picks SET
      title_ko     = COALESCE(${input.titleKo ?? null}, title_ko),
      title_en     = COALESCE(${input.titleEn ?? null}, title_en),
      body_ko      = COALESCE(${input.bodyKo ?? null}, body_ko),
      body_en      = COALESCE(${input.bodyEn ?? null}, body_en),
      ai_tuned     = COALESCE(${input.aiTuned ?? null}, ai_tuned),
      image_url    = COALESCE(${input.imageUrl ?? null}, image_url),
      link_url     = COALESCE(${input.linkUrl ?? null}, link_url),
      link_domain  = COALESCE(${input.linkDomain ?? null}, link_domain),
      author_label = COALESCE(${input.authorLabel ?? null}, author_label),
      sort_order   = COALESCE(${input.sortOrder ?? null}, sort_order),
      enabled      = COALESCE(${input.enabled ?? null}, enabled),
      updated_at   = NOW(),
      version      = version + 1
    WHERE id = ${id} AND version = ${expectedVersion} AND author_type = 'editor'
    RETURNING *
  `;
  const updated = (rows as ExpertPick[])[0];
  return updated ?? "conflict";
}

export async function deleteExpertPick(id: number): Promise<boolean> {
  const rows = await sql`
    DELETE FROM expert_picks
    WHERE id = ${id} AND author_type = 'editor'
    RETURNING id
  `;
  return (rows as { id: number }[]).length > 0;
}

export async function incrementExpertPickViewCount(id: number): Promise<void> {
  await sql`
    UPDATE expert_picks SET
      view_count = view_count + 1,
      last_viewed_at = NOW(),
      updated_at = updated_at
    WHERE id = ${id}
  `;
}

export async function incrementExpertPickViewCountBatch(
  ids: number[],
): Promise<void> {
  const normalized = [...new Set(ids)];
  if (!normalized.length) return;
  await Promise.all(normalized.map((id) => incrementExpertPickViewCount(id)));
}

export async function claimExpertPickViewEvent(
  id: number,
  viewerHash: string,
  bucketStart: Date,
): Promise<boolean> {
  const rows = (await sql`
    INSERT INTO expert_pick_view_events (expert_pick_id, viewer_hash, bucket_start)
    VALUES (${id}, ${viewerHash}, ${bucketStart.toISOString()})
    ON CONFLICT (expert_pick_id, viewer_hash, bucket_start) DO NOTHING
    RETURNING expert_pick_id
  `) as { expert_pick_id: number }[];
  return rows.length > 0;
}

// ─── Content Likes (콘텐츠 타입 공용 좋아요 집계) ───────────────────────────────
// 실시간/불타는 키워드/핫토픽/전문가픽 4개 타입이 content_type 컬럼으로만
// 구분되는 이 테이블 두 개를 공유한다. 타입별로 스키마를 늘리지 않기 위함.

export interface ContentLikeResult {
  liked: boolean;
  likeCount: number;
  // 이미 같은 상태였던 요청(중복 좋아요/중복 취소)은 DB를 건드리지 않으므로
  // false — 호출부가 "실제로 집계가 바뀌었는지"를 구분할 수 있게 한다.
  changed: boolean;
}

export async function getContentLikeCount(
  contentType: string,
  contentId: string,
): Promise<number> {
  const rows = (await sql`
    SELECT like_count FROM content_likes
    WHERE content_type = ${contentType} AND content_id = ${contentId}
  `) as { like_count: number }[];
  return rows[0]?.like_count ?? 0;
}

export async function getContentLikeCounts(
  contentType: string,
  contentIds: string[],
): Promise<Record<string, number>> {
  if (contentIds.length === 0) return {};
  const rows = (await sql`
    SELECT content_id, like_count FROM content_likes
    WHERE content_type = ${contentType} AND content_id = ANY(${contentIds})
  `) as { content_id: string; like_count: number }[];

  const result: Record<string, number> = {};
  for (const row of rows) result[row.content_id] = row.like_count;
  return result;
}

export async function likeContent(
  contentType: string,
  contentId: string,
  viewerHash: string,
): Promise<ContentLikeResult> {
  const claimed = (await sql`
    INSERT INTO content_like_events (content_type, content_id, viewer_hash)
    VALUES (${contentType}, ${contentId}, ${viewerHash})
    ON CONFLICT (content_type, content_id, viewer_hash) DO NOTHING
    RETURNING content_type
  `) as { content_type: string }[];
  const changed = claimed.length > 0;

  if (changed) {
    await sql`
      INSERT INTO content_likes (content_type, content_id, like_count, updated_at)
      VALUES (${contentType}, ${contentId}, 1, NOW())
      ON CONFLICT (content_type, content_id) DO UPDATE
      SET like_count = content_likes.like_count + 1,
          updated_at = NOW()
    `;
  }

  const likeCount = await getContentLikeCount(contentType, contentId);
  return { liked: true, likeCount, changed };
}

export async function unlikeContent(
  contentType: string,
  contentId: string,
  viewerHash: string,
): Promise<ContentLikeResult> {
  const claimed = (await sql`
    DELETE FROM content_like_events
    WHERE content_type = ${contentType}
      AND content_id = ${contentId}
      AND viewer_hash = ${viewerHash}
    RETURNING content_type
  `) as { content_type: string }[];
  const changed = claimed.length > 0;

  if (changed) {
    // like_count가 이미 0인데 다른 기기의 unlike 이벤트가 뒤늦게 도착하는
    // 경쟁 상황에서도 음수로 내려가지 않도록 GREATEST로 하한을 둔다.
    await sql`
      UPDATE content_likes
      SET like_count = GREATEST(like_count - 1, 0),
          updated_at = NOW()
      WHERE content_type = ${contentType} AND content_id = ${contentId}
    `;
  }

  const likeCount = await getContentLikeCount(contentType, contentId);
  return { liked: false, likeCount, changed };
}
