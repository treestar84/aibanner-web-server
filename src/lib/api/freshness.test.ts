import test from "node:test";
import assert from "node:assert/strict";
import { buildFreshness, cacheControlByMode, nextHotExpiry } from "./freshness";
test("scheduled freshness reports delayed data after a 15 minute grace period", () => {
  const now = new Date("2026-10-22T06:30:00Z");
  assert.equal(
    buildFreshness("2026-10-22T04:10:00Z", "2026-10-22T06:10:00Z", now)
      .scheduleStatus,
    "delayed",
  );
  assert.equal(
    buildFreshness("2026-10-22T06:10:00Z", "2026-10-23T00:10:00Z", now)
      .scheduleStatus,
    "on_schedule",
  );
  assert.equal(
    buildFreshness("invalid", undefined, now).scheduleStatus,
    "unknown",
  );
});

test("메타와 양쪽 순위 캐시는 예약 및 15분 지연 판정 시각을 넘지 않는다", () => {
  const at = "2026-12-27T00:10:00Z";
  for (const route of ["top", "hot", "meta"] as const) {
    for (const seconds of [-361, -359, -301, -300, -60, -1, 0, 1, 60, 825, 850, 899]) {
      const now = new Date(Date.parse(at) + seconds * 1000);
      const header = cacheControlByMode("realtime", route, at, now);
      const ttl = (key: string) => Number(header.match(new RegExp(key + "=(\\d+)"))?.[1] ?? 0);
      const retention = ttl("s-maxage") + ttl("stale-while-revalidate");
      assert.ok(retention <= (seconds < 0 ? -seconds : 900 - seconds), route + " " + seconds);
      if (seconds >= 0) assert.ok(retention <= 75);
    }
    assert.equal(cacheControlByMode("realtime", route, at, new Date(Date.parse(at) - 1)), "no-store");
  }
});

test("지연 확정 뒤와 잘못된 시각은 일반 캐시를 쓰며 검색은 별도다", () => {
  const at = "2026-12-27T00:10:00Z";
  const now = new Date("2026-12-27T00:25:00Z");
  const normal = "public, s-maxage=300, stale-while-revalidate=60";
  assert.equal(cacheControlByMode("realtime", "top", at, now), normal);
  assert.equal(cacheControlByMode("realtime", "meta", "invalid", now), normal);
  assert.equal(cacheControlByMode("realtime", "search"), "public, s-maxage=30, stale-while-revalidate=15");
  assert.equal(buildFreshness(at, at, now).scheduleStatus, "delayed");
});

test("타는중은 다음 예약 전에도 목록에서 가장 먼저 빠지는 키워드를 기준으로 캐시를 끝낸다", () => {
  const now = new Date("2026-12-27T05:54:15.681Z");
  const scheduled = "2026-12-27T06:10:00Z";
  const first = "2026-12-27T05:55:04.927Z";
  const expiry = nextHotExpiry([scheduled, "invalid", first].map((hot_expires_at_utc) => ({ hot_expires_at_utc })));
  assert.equal(expiry, first);
  assert.equal(nextHotExpiry([]), null);
  assert.equal(cacheControlByMode("realtime", "hot", scheduled, now, expiry), "public, s-maxage=49");
  assert.equal(cacheControlByMode("realtime", "hot", scheduled, new Date(first), expiry), "no-store");
  assert.equal(cacheControlByMode("realtime", "hot", scheduled, new Date("2026-12-27T06:09:55Z"),
    "2026-12-27T07:10:00Z"), "public, s-maxage=5");
  assert.equal(cacheControlByMode("realtime", "hot", scheduled, now, null),
    "public, s-maxage=300, stale-while-revalidate=60");
});

test("수동 노출 종료는 보이는 항목에만 적용하고 목록 유효 기간을 넘지 않는다", () => {
  const first = "2026-12-29T01:00:00.000Z";
  const later = "2026-12-29T03:00:00.000Z";
  const expiries = new Map([["visible", first], ["invisible", "2026-12-29T00:00:00Z"]]);
  assert.equal(nextHotExpiry([{ keyword_id: "visible", hot_expires_at_utc: later }], expiries), first);
  assert.equal(nextHotExpiry([{ keyword_id: "other", hot_expires_at_utc: later }], expiries), later);
  assert.equal(nextHotExpiry([], expiries), null);
});
