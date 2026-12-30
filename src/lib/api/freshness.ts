import type { PipelineMode } from "@/lib/pipeline/mode";

import { resolveScheduleUtc, scheduleUtcToKstStrings } from "@/lib/pipeline/schedule";

const GRACE_SECONDS = 15 * 60;

/** Count each KST window once. Late runs merged into a later edition
 * cannot fill a past window. The open window remains pending until it closes. */
export function publicationCoverage(times: readonly string[], now: Date, schedule = resolveScheduleUtc()) {
  const date = new Date(+now + 9 * 3_600_000).toISOString().slice(0, 10);
  const planned = scheduleUtcToKstStrings(schedule).map(t => Date.parse(date + "T" + t + ":00+09:00"));
  const updates = times.map(t => Date.parse(t)).filter(t => t <= +now).sort((a, b) => a - b);
  let due = 0, published = 0, missed = 0, late = 0;
  for (const [i, start] of planned.entries()) {
    if (start > +now) break;
    due++;
    const end = planned[i + 1] ?? Infinity;
    const first = updates.find(t => t >= start && t < end);
    if (first !== undefined) {
      published++;
      if (first >= start + GRACE_SECONDS * 1_000) late++;
    } else if (end <= +now) {
      missed++;
    }
  }
  return { date, planned: planned.length, due, published, missed, late, pending: due - published - missed };
}

export function buildFreshness(
  updatedAtUtc: string,
  nextUpdateAtUtc: string | undefined,
  now = new Date(),
  publicationTimes?: readonly string[],
) {
  const generatedAt = now.toISOString();
  const updatedMs = new Date(updatedAtUtc).getTime();
  const generatedMs = new Date(generatedAt).getTime();
  const ingestionLagSec = Number.isFinite(updatedMs)
    ? Math.max(0, Math.floor((generatedMs - updatedMs) / 1000))
    : null;

  const nextMs = Date.parse(nextUpdateAtUtc ?? "");
  const overdueSec = Number.isFinite(nextMs) ? Math.max(0, Math.floor((generatedMs - nextMs) / 1000)) : null;
  const coverage = publicationTimes && publicationCoverage(publicationTimes, now);
  return {
    scheduleStatus: overdueSec === null ? "unknown" : overdueSec >= GRACE_SECONDS ? "delayed"
      : coverage?.missed ? "incomplete" : "on_schedule",
    coverage,
    overdueSec,
    generatedAt,
    ingestionLagSec,
  };
}

/** 타는중 항목의 노출 자격은 마지막으로 상위권에 든 시점부터 계산한다. */
export function nextHotExpiry(
  rows: readonly { keyword_id?: string; hot_expires_at_utc: string }[],
  manualExpiries?: ReadonlyMap<string, string>,
): string | null {
  const earliest = Math.min(...rows.flatMap((row) => [
    new Date(row.hot_expires_at_utc).getTime(),
    new Date(manualExpiries?.get(row.keyword_id ?? "") ?? "").getTime(),
  ]).filter(Number.isFinite));
  return Number.isFinite(earliest) ? new Date(earliest).toISOString() : null;
}

export function cacheControlByMode(
  _mode: PipelineMode,
  route: "top" | "hot" | "meta" | "search",
  nextUpdateAtUtc?: string,
  now = new Date(),
  nextExpiryAt?: string | null,
): string {
  if (route === "search") return "public, s-maxage=30, stale-while-revalidate=15";
  const scheduled = Date.parse(nextUpdateAtUtc ?? "");
  const delayed = scheduled + GRACE_SECONDS * 1_000;
  // 수집 중에는 짧게 재확인하고, 시각을 알 수 없거나 장기 지연 중이면 평소 한도를 쓴다.
  const collecting = +now >= scheduled && +now < delayed;
  const maxAge = collecting ? 60 : 300;
  const stale = collecting ? 15 : 60;
  // 캐시에 남은 이전 판정이 다음 예약 시각이나 지연 표시 시각을 넘지 않게 한다.
  const scheduledBoundary = +now < scheduled ? scheduled : collecting ? delayed : Infinity;
  const expires = route === "hot" ? Date.parse(nextExpiryAt ?? "") : NaN;
  const boundary = Number.isFinite(expires) ? Math.min(scheduledBoundary, expires) : scheduledBoundary;
  const remaining = Math.floor((boundary - now.getTime()) / 1_000);
  if (remaining < 1) return "no-store";
  const age = Math.min(maxAge, remaining);
  const revalidate = Math.min(stale, remaining - age);
  return `public, s-maxage=${age}` + (revalidate ? `, stale-while-revalidate=${revalidate}` : "");
}
