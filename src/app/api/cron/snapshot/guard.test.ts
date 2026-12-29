import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";
import { latestDueSlot, resolveScheduleUtc } from "@/lib/pipeline/schedule";

test("인증·슬롯·실행 ID 확인이 실제 수집보다 먼저 이뤄진다", async t => {
  const { db } = await postgresFixture(t);
  const before = process.env.CRON_SECRET;
  t.after(() => {
    if (before === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = before;
  });
  process.env.CRON_SECRET = "fixture";
  const { GET } = await import("./route");
  const { claimRun, finishRun } = await import("@/lib/db/pipeline-guards");
  const slot = latestDueSlot(new Date(), resolveScheduleUtc("realtime"));
  const run = { slot, mode: "realtime" as const, scheduled: null, triggerId: "1001" };
  const request = (id: string, auth = "fixture") => GET(new NextRequest("https://example.invalid/api/cron/snapshot?mode=realtime", {
    headers: { authorization: `Bearer ${auth}`, "x-github-run-id": id },
  }));
  assert.equal((await request("1001", "invalid")).status, 401);
  assert.equal((await request("malformed")).status, 400);
  assert.equal(await claimRun(run), "claimed");
  assert.equal((await request("1002")).status, 409);
  await finishRun(run, null);
  assert.equal((await request("1003")).status, 409);
  await db.exec("UPDATE snapshot_runs SET status='published', snapshot_id='test'");
  assert.equal((await (await request("1004")).json()).skipped, "already_published");
  await db.exec("UPDATE snapshot_runs SET slot_utc=slot_utc - INTERVAL '1 day'");
  assert.equal((await (await request("1001")).json()).skipped, "already_published");
  assert.equal((await db.query("SELECT * FROM resource_lease")).rows.length, 0);
  assert.equal((await db.query("SELECT * FROM snapshot_runs")).rows.length, 1);
});
