import {
  isVisibleForYouTubeFilter,
  type YouTubeVideoType,
} from "@/lib/youtube-video-type";

/** 필터별 약속한 범위를 먼저 선택한 뒤 본문 객체를 중복 제거한다. */
export function selectVideoPool<
  T extends { video_id: string; video_type: YouTubeVideoType },
>(source: { manual: T[]; all: T[]; longform: T[]; shorts: T[] }): T[] {
  const groups = [
    [...source.manual, ...source.all].slice(0, 50),
    [
      ...source.manual.filter((v) =>
        isVisibleForYouTubeFilter(v.video_type, "longform"),
      ),
      ...source.longform,
    ].slice(0, 20),
    [
      ...source.manual.filter((v) =>
        isVisibleForYouTubeFilter(v.video_type, "shorts"),
      ),
      ...source.shorts,
    ].slice(0, 20),
  ];
  const seen = new Set<string>();
  return groups
    .flat()
    .filter(
      (v) => !!v.video_id && !seen.has(v.video_id) && !!seen.add(v.video_id),
    );
}
