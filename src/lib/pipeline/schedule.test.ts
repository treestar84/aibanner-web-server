import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  defaultScheduleUtcForMode,
  missedPublicationSlots,
  latestDueSlot,
  publicationTimes,
  secondsSinceDueSlot,
  parseScheduleUtc,
  scheduleKstForMode,
  scheduleUtcToKstStrings,
} from "./schedule";

describe("pipeline schedule", () => {
  it("ignores malformed slots and recovers when both inputs are invalid", () => {
    assert.deepEqual(parseScheduleUtc("0:10:30,4junk:30,06:10", "oops"), [{ hour: 6, minute: 10 }]);
    assert.deepEqual(parseScheduleUtc("bad", "bad"), parseScheduleUtc(undefined, defaultScheduleUtcForMode()));
  });

  it("counts uncovered publication intervals across midnight and late runs", () => {
    const schedule = parseScheduleUtc(undefined, defaultScheduleUtcForMode());
    const at = (previous: string | undefined, current: string) =>
      missedPublicationSlots(previous, new Date(current), schedule);
    assert.equal(at(undefined, "2026-12-26T05:40:00Z"), 0);
    assert.equal(at("2026-12-25T13:33:04Z", "2026-12-26T05:40:39Z"), 2);
    assert.equal(at("2026-12-26T05:40:39Z", "2026-12-26T12:51:38Z"), 0);
    assert.equal(at("2026-12-26T06:10:00Z", "2026-12-27T00:10:00Z"), 0);
    assert.equal(at("2026-12-26T06:10:00Z", "2026-12-28T00:10:00Z"), 4);
    assert.equal(at("2026-12-26T06:20:00Z", "2026-12-26T06:25:00Z"), 0);
  });
  it("keeps the default realtime schedule aligned with app-visible KST slots", () => {
    assert.equal(defaultScheduleUtcForMode("realtime"), "0:10,2:10,4:10,6:10");
    assert.deepEqual(scheduleKstForMode("realtime"), [
      "09:10",
      "11:10",
      "13:10",
      "15:10",
    ]);
  });

  it("deduplicates and sorts parsed UTC slots before converting to KST", () => {
    const slots = parseScheduleUtc("6:10,0:10,6:10,2:10", "0:10");

    assert.deepEqual(scheduleUtcToKstStrings(slots), [
      "09:10",
      "11:10",
      "15:10",
    ]);
  });
});

it('watchdog resolves overdue slots across midnight without creating new slots', () => {
  assert.equal(latestDueSlot(new Date('2026-10-22T00:09:00Z')).toISOString(), '2026-10-21T06:10:00.000Z');
  assert.equal(latestDueSlot(new Date('2026-10-22T04:43:00Z')).toISOString(), '2026-10-22T04:10:00.000Z');
  assert.equal(latestDueSlot(new Date('2026-10-22T06:10:00Z')).toISOString(), '2026-10-22T06:10:00.000Z');
});


it("발행 시각을 기준으로 한국 날짜·분과 다음 예약을 일관되게 계산한다", () => {
  const schedule = parseScheduleUtc("0:10,2:10,4:10,6:10", "");
  assert.deepEqual(publicationTimes(new Date("2026-12-26T15:00:30.999Z"), schedule), {
    snapshotId: "20261227_0000_KST", nextUpdateAt: "2026-12-27T00:10:00.000Z",
  });
  const onTime = new Date("2026-12-27T02:10:00Z");
  assert.equal(publicationTimes(onTime, schedule).nextUpdateAt, "2026-12-27T04:10:00.000Z");
  assert.equal(secondsSinceDueSlot(onTime, schedule), 0);
  assert.equal(secondsSinceDueSlot(new Date("2026-12-27T02:25:00.300Z"), schedule), 900);
  assert.equal(secondsSinceDueSlot(new Date("2026-12-27T00:00:00Z"), schedule), 17 * 3600 + 50 * 60);
});
