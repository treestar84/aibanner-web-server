import { isPlayablePodcast } from "@/lib/content/podcast";

const PODCAST_NOTE =
  "본 팟캐스트는 복수 출처 뉴스를 AI가 종합해 생성한 오디오입니다";

// Keep the compatibility tool name. The publication cadence is weekly.
export function podcastForTool(value: unknown, now = new Date()) {
  if (!isPlayablePodcast(value, now) ||
      typeof value.title !== "string" || !value.title.trim() ||
      typeof value.description !== "string") return null;

  const hosts = Array.isArray(value.hosts)
    ? value.hosts.flatMap((host: unknown) => {
        if (!host || typeof host !== "object" || !("id" in host) ||
            typeof host.id !== "string" || !host.id.trim()) return [];
        return [{ name: host.id.trim() }];
      })
    : [];

  return {
    expiresAt: value.expires_at ? Date.parse(value.expires_at) : null,
    data: {
      date: value.date,
      title: value.title,
      description: value.description,
      audio_url: value.audio_url,
      duration_seconds: value.duration_seconds,
      hosts,
      note: PODCAST_NOTE,
    },
  };
}

export function currentPodcast(item: ReturnType<typeof podcastForTool>, now = Date.now()) {
  if (!item || (item.expiresAt !== null && item.expiresAt <= now)) return null;
  return item.data;
}
