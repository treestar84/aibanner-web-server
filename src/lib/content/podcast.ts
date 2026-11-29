type Metadata = Record<string, unknown>;
export function buildRecentPodcasts(
  latest: Metadata,
  objects: Metadata[],
): Metadata[] {
  const byDate = new Map<string, Metadata>();
  const last = Date.parse(String(latest.date));
  for (const object of objects) {
    const name = String(object.name ?? "");
    const match =
      /^podcasts\/(\d{4})\/(\d{2})\/(\d{2})\/podcast-\d{4}-\d{2}-\d{2}-[^/]+\.mp3$/.exec(
        name,
      );
    if (!match || Number(object.size) <= 0) continue;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const days = (last - Date.parse(date)) / 86400000;
    if (!Number.isFinite(days) || days < 0 || days >= 7) continue;
    const old = byDate.get(date);
    if (
      !old ||
      Date.parse(String(object.updated)) > Date.parse(String(old.updated))
    )
      byDate.set(date, object);
  }
  const url = new URL(String(latest.audio_url));
  const bucket = url.pathname.split("/")[1];
  const episodes: Metadata[] = [latest];
  for (const [date, object] of byDate) {
    const name = String(object.name);
    const episodeId = name
      .split("/")
      .at(-1)!
      .replace(/\.mp3$/, "");
    if (episodeId === latest.episode_id) continue;
    episodes.push({
      ...latest,
      date,
      episode_id: episodeId,
      title: `오늘의 AI 뉴스 토크 - ${date}`,
      audio_url: new URL(`/${bucket}/${name}`, url).toString(),
      size_bytes: Number(object.size),
    });
  }
  return episodes
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 7);
}
/** 기존 앱의 GCS 목록 조회를 발행 시 1회로 옮긴다. 음원 GET은 실행하지 않는다. */
export async function readRecentPodcasts(
  latest: Metadata,
  read: (url: string) => Promise<Metadata>,
): Promise<Metadata[]> {
  try {
    const audio = new URL(String(latest.audio_url));
    const date = String(latest.date);
    const bucket = audio.pathname.split("/")[1];
    if (
      audio.protocol !== "https:" ||
      audio.hostname !== "storage.googleapis.com" ||
      !bucket ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date)
    )
      return [latest];
    const recentDate = new Date(Date.parse(date) - 6 * 86400000)
      .toISOString()
      .slice(0, 10);
    const months = [...new Set([date.slice(0, 7), recentDate.slice(0, 7)])];
    const results = await Promise.all(
      months.map((month) =>
        read(
          `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o?prefix=${encodeURIComponent(`podcasts/${month.replace("-", "/")}/`)}&maxResults=80`,
        ),
      ),
    );
    const objects = results.flatMap((result) =>
      Array.isArray(result.items) ? (result.items as Metadata[]) : [],
    );
    return buildRecentPodcasts(latest, objects);
  } catch {
    return [latest];
  }
}
