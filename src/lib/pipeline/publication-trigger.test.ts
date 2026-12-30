import assert from "node:assert/strict";
import test from "node:test";
import { scheduledPublication } from "./publication-trigger";

const occurrence = {
  "ce-id": "schx_def456", "ce-vssschedulename": "realtime-news",
  "ce-vssnamespace": "default", "ce-vssschedulesource": "static",
  "ce-type": "com.vercel.schedule.v1beta", "ce-vssscheduledat": "2026-12-31T00:10:00.000Z",
};

test("예약 표준 시각을 보존하며 지연·월말·중복 전송을 구분한다", () => {
  for (const day of ["2026-12-31", "2027-01-01"]) {
    for (const hour of ["00", "02", "04", "06"]) {
      const at = day + "T" + hour + ":10:00Z";
      const headers = new Headers({ ...occurrence, "ce-vssscheduledat": at });
      for (const lag of [0, 15 * 60, 7199]) {
        const run = scheduledPublication(headers, new Date(Date.parse(at) + lag * 1000), "production");
        assert.equal(run?.triggerId, "vc-schx_def456");
        assert.equal(run?.slot.getTime(), Date.parse(at));
        assert.equal(run?.scheduled?.getTime(), Date.parse(at));
      }
      for (const lag of [-1, 7200, 21600, 86400]) {
        assert.equal(scheduledPublication(headers, new Date(Date.parse(at) + lag * 1000), "production"), null);
      }
    }
  }
});

test("미리보기·잘못된 제공자·임의 시각과 중복 공급자 헤더는 원천 차단한다", () => {
  const now = new Date("2026-12-31T00:24:22Z");
  const parse = (headers: Headers, env = "production") => scheduledPublication(headers, now, env);
  for (const key of Object.keys(occurrence)) {
    const h = new Headers(occurrence);
    h.delete(key);
    assert.equal(parse(h), null);
  }
  for (const [key, value] of [
    ["ce-id", "?"], ["ce-type", "arbitrary"], ["ce-vssnamespace", "other"],
    ["ce-vssschedulename", "other"], ["ce-vssschedulesource", "dynamic"],
    ["ce-vssscheduledat", "2026-12-31T00:21:00Z"], ["ce-vssscheduledat", "2026-12-31T00:10:30Z"],
    ["x-github-run-id", "100"], ["x-scheduled-at", "1600000000"],
  ]) assert.equal(parse(new Headers({ ...occurrence, [key]: value })), null);
  assert.equal(parse(new Headers(occurrence), "preview"), null);
  assert.equal(parse(new Headers(occurrence), "development"), null);
});
