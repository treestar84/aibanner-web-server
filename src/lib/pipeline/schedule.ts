import type { PipelineMode } from "./mode";

export interface ScheduleSlot {
  hour: number;
  minute: number;
}

const MINUTES_PER_DAY = 24 * 60;
const KST_OFFSET_MINUTES = 9 * 60;
const DEFAULT_SCHEDULE_UTC = "0:10,2:10,4:10,6:10";

export function defaultScheduleUtcForMode(_mode?: PipelineMode): string {
  return DEFAULT_SCHEDULE_UTC;
}

export function parseScheduleUtc(
  value: string | undefined,
  fallbackRaw: string
): ScheduleSlot[] {
  const raw = value?.trim() || fallbackRaw;
  const slots = raw
    .split(",")
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => {
      const match = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(chunk);
      if (!match) return null;
      const hour = Number(match[1]);
      const minute = Number(match[2] ?? 0);
      if (
        !Number.isFinite(hour) ||
        !Number.isFinite(minute) ||
        hour < 0 ||
        hour > 23 ||
        minute < 0 ||
        minute > 59
      ) {
        return null;
      }
      return { hour, minute };
    })
    .filter((slot): slot is ScheduleSlot => slot !== null)
    .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));

  if (slots.length === 0) {
    return raw === fallbackRaw
      ? parseScheduleUtc(undefined, DEFAULT_SCHEDULE_UTC)
      : parseScheduleUtc(undefined, fallbackRaw);
  }

  return slots.filter((slot, index) => {
    if (index === 0) return true;
    const prev = slots[index - 1];
    return prev.hour !== slot.hour || prev.minute !== slot.minute;
  });
}

export function resolveScheduleUtc(_mode?: PipelineMode): ScheduleSlot[] {
  return parseScheduleUtc(
    process.env.PIPELINE_REALTIME_SCHEDULE_UTC,
    DEFAULT_SCHEDULE_UTC
  );
}

export function scheduleUtcToKstStrings(scheduleUtc: ScheduleSlot[]): string[] {
  const uniqueSortedMinutes = Array.from(
    new Set(
      scheduleUtc.map(
        (slot) =>
          (slot.hour * 60 + slot.minute + KST_OFFSET_MINUTES) % MINUTES_PER_DAY
      )
    )
  ).sort((a, b) => a - b);

  return uniqueSortedMinutes.map((totalMinutes) => {
    const hour = Math.floor(totalMinutes / 60);
    const minute = totalMinutes % 60;
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  });
}

export function scheduleKstForMode(mode?: PipelineMode): string[] {
  return scheduleUtcToKstStrings(resolveScheduleUtc(mode));
}

/** Most recent intended slot, including yesterday before the first slot. */
export function latestDueSlot(now = new Date(), schedule = resolveScheduleUtc()): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const candidates = [-1, 0].flatMap(day => schedule.map(slot =>
    today + day * 86400000 + (slot.hour * 60 + slot.minute) * 60000));
  return new Date(Math.max(...candidates.filter(time => time <= now.getTime())));
}

/** 두 실제 발행 사이에 결과가 한 번도 없었던 예정 구간 수. 현재 구간은 방금 채웠다. */
export function missedPublicationSlots(
  previous: string | Date | undefined,
  current: Date,
  schedule: readonly ScheduleSlot[],
): number {
  if (!previous) return 0;
  const start = new Date(previous).getTime();
  const end = current.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  const day = MINUTES_PER_DAY * 60_000;
  let due = 0;
  for (const { hour, minute } of schedule) {
    const offset = (hour * 60 + minute) * 60_000;
    due += Math.floor((end - offset) / day) - Math.floor((start - offset) / day);
  }
  return Math.max(0, due - 1);
}

export function buildSnapshotId(now: Date): string {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(kst.getUTCDate()).padStart(2, "0");
  const hh = String(kst.getUTCHours()).padStart(2, "0");
  const min = String(kst.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}${mm}${dd}_${hh}${min}_KST`;
}

function nextScheduledTime(scheduleUtc: ScheduleSlot[], now: Date): Date {
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const next = new Date(now);

  const sameDaySlot = scheduleUtc.find(
    (slot) => slot.hour * 60 + slot.minute > nowMinutes
  );
  if (sameDaySlot) {
    next.setUTCHours(sameDaySlot.hour, sameDaySlot.minute, 0, 0);
    return next;
  }

  const first = scheduleUtc[0];
  next.setUTCDate(next.getUTCDate() + 1);
  next.setUTCHours(first.hour, first.minute, 0, 0);
  return next;
}

/** 회차 이름과 다음 갱신 시각이 분 경계에서 어긋나지 않도록 한 시각을 공유한다. */
export function publicationTimes(at: Date, schedule = resolveScheduleUtc()) {
  return {
    snapshotId: buildSnapshotId(at),
    nextUpdateAt: nextScheduledTime(schedule, at).toISOString(),
  };
}

export function secondsSinceDueSlot(at: Date, schedule = resolveScheduleUtc()) {
  const due = latestDueSlot(at, schedule);
  return Math.floor((at.getTime() - due.getTime()) / 1000);
}
