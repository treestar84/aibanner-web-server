import type { RunSlot } from "../db/pipeline-guards";
import { latestDueSlot, resolveScheduleUtc } from "./schedule";

// Authentication is checked by the cron route before any provider metadata.
// A delayed or manually started Vercel run may never take a different edition.
export function scheduledPublication(
  headers: Headers,
  now: Date,
  environment = process.env.VERCEL_ENV,
): RunSlot | null {
  if (environment !== "production") return null;
  const id = headers.get("ce-id");
  const scheduledAt = headers.get("ce-vssscheduledat");
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
      headers.get("ce-type") !== "com.vercel.schedule.v1beta" ||
      headers.get("ce-vssschedulename") !== "realtime-news" ||
      headers.get("ce-vssschedulesource") !== "static" ||
      headers.get("ce-vssnamespace") !== "default" ||
      headers.has("x-github-run-id") || headers.has("x-scheduled-at") ||
      !scheduledAt || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.0+)?(?:Z|\+00:00)$/.test(scheduledAt)) {
    return null;
  }
  const scheduled = new Date(scheduledAt);
  const slot = latestDueSlot(now, resolveScheduleUtc("realtime"));
  // After the last edition, the next slot is tomorrow. Don't run an old
  // delivery overnight even if the provider sends it after a long outage.
  if (+scheduled !== +slot || +now - +slot >= 2 * 3_600_000) return null;
  return { mode: "realtime", triggerId: "vc-" + id, scheduled, slot };
}
