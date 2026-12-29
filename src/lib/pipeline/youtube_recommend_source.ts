import { mapWithConcurrency } from "./concurrency";
import { sourceOutcome, type SourceStatus, type SourceSample } from "./source_report";
import { sql } from "@/lib/db/client";
import { listYoutubeRecommendChannels, writeSourceCheckpoints, type SourceCheckpoint } from "@/lib/db/queries";
import {
  classifyYouTubeVideo,
  parseYouTubeIsoDurationSeconds,
  type YouTubeVideoType,
} from "@/lib/youtube-video-type";

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const MAX_RESULTS = 50;
const CHANNEL_CONCURRENCY = 4;

export interface YouTubeCollectionReport {
  status: SourceStatus;
  channels: number;
  failedChannels: number;
  /** 기존 응답과 같은 의미로 신규 등록과 갱신 모두를 센다. */
  inserted: number;
  skipped: number;
  unknownDuration: number;
}

interface YouTubeVideoRow {
  video_id: string;
  channel_id: string;
  channel_name: string;
  title: string;
  thumbnail_url: string;
  video_url: string;
  published_at: string;
  duration_seconds: number | null;
  video_type: YouTubeVideoType;
}

interface PlaylistItem {
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
  snippet?: {
    title?: string;
    channelTitle?: string;
    publishedAt?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
}

interface VideoItem {
  id?: string;
  contentDetails?: { duration?: string };
}

interface ChannelDetails {
  id?: string;
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}

async function youtubeGet<T>(
  path: string,
  params: Record<string, string>,
  apiKey: string,
  deadline: AbortSignal,
  sample: SourceSample,
): Promise<T[]> {
  deadline.throwIfAborted();
  const url = new URL(`${YOUTUBE_API_BASE}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("key", apiKey);
  const response = await fetch(url, {
    signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]),
    redirect: "error",
    headers: { Accept: "application/json" },
  });
  sample.http = response.status;
  sample.attempts = (sample.attempts ?? 0) + 1;
  if (!response.ok) throw new Error(`YouTube API HTTP ${response.status}`);
  const body = await response.json().catch(() => null);
  if (!body) sample.emptyDocument = true;
  if (!Array.isArray(body?.items)) throw new Error("Invalid YouTube API response");
  return body.items;
}

async function fetchChannelVideos(
  channel: { channel_id: string; channel_name: string },
  cutoff: number,
  now: number,
  apiKey: string,
  deadline: AbortSignal,
  sample: SourceSample,
): Promise<{ videos: YouTubeVideoRow[]; skipped: number }> {
  const [details] = await youtubeGet<ChannelDetails>(
    "channels", { part: "contentDetails", id: channel.channel_id }, apiKey, deadline, sample,
  );
  if (details?.id && details.id !== channel.channel_id) throw new Error("YouTube channel ID mismatch");
  const uploads = details?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error("Missing YouTube uploads playlist");

  const items = await youtubeGet<PlaylistItem>(
    "playlistItems",
    { part: "snippet,contentDetails", playlistId: uploads, maxResults: String(MAX_RESULTS) },
    apiKey, deadline, sample,
  );
  let skipped = 0;
  sample.raw = items.length;
  sample.dated = 0;
  const recent = new Map<string, YouTubeVideoRow>();
  for (const item of items) {
    const published = Date.parse(item?.contentDetails?.videoPublishedAt ?? item?.snippet?.publishedAt ?? "");
    if (published <= cutoff) continue;
    const id = item?.contentDetails?.videoId;
    const title = typeof item?.snippet?.title === "string" ? item.snippet.title.trim() : "";
    if (Number.isFinite(published) && published <= now) sample.dated++;
    if (typeof id !== "string" || !/^[\w-]{11}$/.test(id) || !title || !Number.isFinite(published) ||
        published > now || recent.has(id)) {
      skipped++;
      continue;
    }
    const thumbs = item.snippet?.thumbnails ?? {};
    recent.set(id, {
      video_id: id,
      channel_id: channel.channel_id,
      channel_name: (typeof item.snippet?.channelTitle === "string" && item.snippet.channelTitle.trim()) || channel.channel_name,
      title,
      thumbnail_url: thumbs.maxres?.url || thumbs.high?.url || thumbs.medium?.url ||
        thumbs.default?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      video_url: `https://www.youtube.com/watch?v=${id}`,
      published_at: new Date(published).toISOString(),
      duration_seconds: null,
      video_type: "unknown",
    });
  }
  if (items.length && skipped === items.length) throw new Error("No valid YouTube playlist items");
  if (!recent.size) return { videos: [], skipped };

  const videos = await youtubeGet<VideoItem>(
    "videos", { part: "contentDetails", id: [...recent.keys()].join(",") }, apiKey, deadline, sample,
  );
  const available = new Map(videos.filter(video => typeof video?.id === "string")
    .map((video) => [video.id, video.contentDetails?.duration]));
  const rows: YouTubeVideoRow[] = [];
  for (const [id, row] of recent) {
    // 목록 조회 직후 비공개·삭제된 영상은 공개 추천에 넣지 않는다.
    if (!available.has(id)) {
      skipped++;
      continue;
    }
    const seconds = parseYouTubeIsoDurationSeconds(available.get(id));
    if (seconds != null && seconds > 0 && seconds <= 2147483647) {
      row.duration_seconds = seconds;
      row.video_type = classifyYouTubeVideo({ videoUrl: row.video_url, durationSeconds: seconds });
    }
    rows.push(row);
  }
  return { videos: rows, skipped };
}

async function storeVideos(videos: YouTubeVideoRow[], states: SourceCheckpoint[]): Promise<number> {
  if (!states.length) return 0;
  if (!videos.length) {
    await writeSourceCheckpoints(states);
    return 0;
  }
  const writeVideos = sql`
    INSERT INTO youtube_videos (
      video_id, channel_id, channel_name, title, thumbnail_url, video_url,
      published_at, duration_seconds, video_type
    )
    SELECT video_id, channel_id, channel_name, title, thumbnail_url, video_url,
           published_at, duration_seconds, video_type
    FROM jsonb_populate_recordset(NULL::youtube_videos, ${JSON.stringify(videos)}::jsonb)
    ON CONFLICT (video_id) DO UPDATE SET
      channel_id = EXCLUDED.channel_id,
      channel_name = EXCLUDED.channel_name,
      title = EXCLUDED.title,
      thumbnail_url = EXCLUDED.thumbnail_url,
      video_url = EXCLUDED.video_url,
      published_at = EXCLUDED.published_at,
      duration_seconds = COALESCE(EXCLUDED.duration_seconds, youtube_videos.duration_seconds),
      video_type = CASE WHEN EXCLUDED.video_type = 'unknown' THEN youtube_videos.video_type
                        ELSE EXCLUDED.video_type END
    RETURNING video_id
  `;
  const [saved] = await sql.transaction([writeVideos, writeSourceCheckpoints(states)]);
  return saved.length;
}

export async function collectAndStoreYoutubeRecommendations(
  windowHours = 72,
): Promise<YouTubeCollectionReport> {
  const apiKey = process.env.YOUTUBE_DATA_API_KEY?.trim();
  if (!apiKey) {
    return { status: "disabled", channels: 0, failedChannels: 0, inserted: 0, skipped: 0, unknownDuration: 0 };
  }
  const now = Date.now();
  const cutoff = now - windowHours * 3_600_000;
  const channels = await listYoutubeRecommendChannels();
  // 보조 수집 지연이 본문 수집의 300초 실행 시간을 잠식하지 않도록 한다.
  const deadline = AbortSignal.timeout(35_000);
  const samples: SourceSample[] = channels.map(() => ({}));
  const results = await mapWithConcurrency(channels.map((channel, i) => ({ channel, sample: samples[i] })),
    CHANNEL_CONCURRENCY, ({ channel, sample }) => fetchChannelVideos(channel, cutoff, now, apiKey, deadline, sample));
  const states: SourceCheckpoint[] = [];
  let failedChannels = 0;
  let skipped = 0;
  const unique = new Map<string, YouTubeVideoRow>();
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      failedChannels++;
      continue;
    }
    const latest = result.value.videos.map(row => row.published_at).sort().at(-1);
    states.push({
      source_key: "recommend:youtube:" + channels[index].channel_id,
      last_success_at_utc: new Date(now).toISOString(),
      last_published_at_utc: latest ?? null,
      last_item_count: result.value.videos.length,
      last_window_hours: windowHours,
    });
    skipped += result.value.skipped;
    for (const video of result.value.videos) {
      if (unique.has(video.video_id)) skipped++;
      else unique.set(video.video_id, video);
    }
  }
  const videos = [...unique.values()];
  const unknownDuration = videos.filter((row) => row.duration_seconds == null).length;
  const inserted = await storeVideos(videos, states);
  results.forEach((result, index) => {
    const accepted = result.status === "fulfilled" ? result.value.videos.length : 0;
    const sample = samples[index];
    console.info("[source-part]", JSON.stringify({
      source: "recommend:youtube:" + channels[index].channel_id, ...sample, accepted,
      state: sourceOutcome(sample, accepted, result.status === "rejected"),
      ...(result.status === "fulfilled" && { successAt: new Date(now).toISOString() }),
    }));
  });
  const status = failedChannels > 0 && failedChannels === channels.length ? "failed"
    : failedChannels || skipped || unknownDuration ? "partial"
    : inserted ? "ok" : "empty";
  return { status, channels: channels.length, failedChannels, inserted, skipped, unknownDuration };
}
