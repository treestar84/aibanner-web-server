import assert from "node:assert/strict";
import test from "node:test";

// DB 클라이언트는 주소가 없으면 import만으로 실패한다. 실제로 연결하지는 않는다.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost/test";
const load = () => import("./daily_cleanup");

const NOW = new Date("2026-12-25T06:10:00Z");
const lastRun = (hoursAgo: number) => [
  { source_key: "realtime:rss", last_success_at_utc: NOW.toISOString() },
  {
    source_key: "maintenance:cleanup",
    last_success_at_utc: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
  },
];

test("몇 시에 실행되든 하루가 지났으면 정리한다", async () => {
  const { isCleanupDue } = await load();
  assert.equal(isCleanupDue(lastRun(24), NOW), true);
  assert.equal(isCleanupDue(lastRun(20), NOW), true, "어제보다 조금 일찍 실행돼도 건너뛰지 않는다");
  assert.equal(isCleanupDue(lastRun(24 * 21), NOW), true);
});

test("같은 날 두 번 정리하지 않는다", async () => {
  const { isCleanupDue } = await load();
  for (const hours of [0, 2, 6, 19]) assert.equal(isCleanupDue(lastRun(hours), NOW), false);
});

test("한 번도 정리한 적이 없으면 바로 정리한다", async () => {
  const { isCleanupDue } = await load();
  assert.equal(isCleanupDue([], NOW), true);
});
