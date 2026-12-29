import type { PipelineMode } from "@/lib/pipeline/mode";

const GRACE_SECONDS = 15 * 60;

export function buildFreshness(updatedAtUtc: string, nextUpdateAtUtc: string | undefined, now = new Date()) {
  const generatedAt = now.toISOString();
  const updatedMs = new Date(updatedAtUtc).getTime();
  const generatedMs = new Date(generatedAt).getTime();
  const ingestionLagSec = Number.isFinite(updatedMs)
    ? Math.max(0, Math.floor((generatedMs - updatedMs) / 1000))
    : null;

  const nextMs = Date.parse(nextUpdateAtUtc ?? "");
  const overdueSec = Number.isFinite(nextMs) ? Math.max(0, Math.floor((generatedMs - nextMs) / 1000)) : null;
  return {
    scheduleStatus: overdueSec === null ? "unknown" : overdueSec >= GRACE_SECONDS ? "delayed" : "on_schedule",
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
