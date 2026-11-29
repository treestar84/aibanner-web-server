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
      const [hourText, minuteText = "0"] = chunk.split(":");
      const hour = Number.parseInt(hourText, 10);
      const minute = Number.parseInt(minuteText, 10);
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
    return parseScheduleUtc(undefined, fallbackRaw);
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
