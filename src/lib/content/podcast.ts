import { z } from "zod";
import { makeSection, type ContentSection } from "./contract";

type Metadata = Record<string, unknown>;
const podcastIndex = "https://ainews-amber.vercel.app/podcasts/index.json";
const bucket = "https://storage.googleapis.com/vibenow-podcasts-ai-news-458516";
const timestamp = z.iso.datetime({ offset: true });
const episode = z.object({
  status: z.literal("ready"),
  source_count: z.number().int().min(3).max(20),
  duration_seconds: z.number().int().positive(),
  date: z.iso.date(),
  generated_at: timestamp,
  episode_id: z.string().regex(/^podcast-\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/),
  audio_url: z.string(),
  cdn_url: z.string().optional(),
  expires_at: timestamp.nullish(),
});

export function isPlayablePodcast(value: unknown, now = new Date()): value is z.infer<typeof episode> & Metadata {
  const parsed = episode.safeParse(value);
  if (!parsed.success) return false;
  const data = parsed.data;
  const today = new Date(+now + 9 * 3_600_000).toISOString().slice(0, 10);
  const url = bucket + "/podcasts/" + data.date.replaceAll("-", "/") + "/" + data.episode_id + ".mp3";
  return data.date <= today && Date.parse(data.generated_at) <= +now &&
    (!data.expires_at || Date.parse(data.expires_at) > +now) &&
    data.episode_id.startsWith("podcast-" + data.date + "-") &&
    data.audio_url === url && (data.cdn_url ?? url) === url;
}

export function buildRecentPodcasts(latest: Metadata, records: unknown[], now = new Date()): Metadata[] {
  if (!isPlayablePodcast(latest, now)) return [];
  const byDate = new Map<string, Metadata>([[latest.date, latest]]);
  for (const item of records) {
    if (!isPlayablePodcast(item, now) || item.date >= latest.date) continue;
    const previous = byDate.get(item.date);
    if (!previous || Date.parse(item.generated_at) > Date.parse(String(previous.generated_at))) {
      byDate.set(item.date, item);
    }
  }
  return [...byDate.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 7);
}

export async function readRecentPodcasts(
  latest: Metadata,
  read: (url: string) => Promise<Metadata>,
  now = new Date(),
): Promise<Metadata[]> {
  if (!isPlayablePodcast(latest, now)) return [];
  try {
    const index = await read(podcastIndex);
    if (index.schema_version === 1 && Array.isArray(index.episodes)) {
      return buildRecentPodcasts(latest, index.episodes, now);
    }
  } catch {
    // Index availability is independent of the latest verified broadcast.
  }
  return [latest];
}

export function podcastSection(
  recent: Metadata[], previous?: ContentSection, now = new Date(),
): ContentSection | undefined {
  const fresh = recent[0];
  const old = previous?.data.latest;
  const usable = isPlayablePodcast(fresh, now);
  if (previous && isPlayablePodcast(old, now) &&
      (!usable || old.date > fresh.date || (old.date === fresh.date &&
        Date.parse(old.generated_at) > Date.parse(fresh.generated_at)))) {
    const records = Array.isArray(previous.data.recent) ? previous.data.recent : [];
    return { ...makeSection({ latest: old, recent: buildRecentPodcasts(old, records, now) },
      old.generated_at), status: "carried" };
  }
  if (!usable) return undefined;
  return makeSection({ latest: fresh, recent: buildRecentPodcasts(fresh, recent, now) }, fresh.generated_at);
}
