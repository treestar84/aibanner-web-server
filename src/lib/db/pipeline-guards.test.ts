import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { postgresFixture } from "./pg-test-fixture";

test("같은 발행 구간·재전송된 실행은 중복 처리하지 않고 실패 이력을 보존한다", async t => {
  const { db } = await postgresFixture(t);
  const { claimRun, finishRun } = await import("./pipeline-guards");
  const run = { mode: "realtime" as const, slot: new Date("2026-12-29T00:10:00Z"), scheduled: null, triggerId: "1" };
  assert.equal(await claimRun(run), "claimed");
  assert.equal(await claimRun({ ...run, triggerId: "2" }), "running");
  await finishRun(run, "20261229_0911_KST");
  assert.equal(await claimRun(run), "published");
  const later = { ...run, slot: new Date("2026-12-29T02:10:00Z") };
  assert.equal(await claimRun(later), "published");
  const retry = { ...later, triggerId: "3" };
  assert.equal(await claimRun(retry), "claimed");
  await finishRun(retry, null);
  assert.equal(await claimRun(retry), "failed");
  assert.equal((await db.query("SELECT * FROM snapshot_runs")).rows.length, 2);
});

test("중복 마이그레이션, 키별 일시 정지, 월간 Exa 최종 한 건 및 일별 정리", async t => {
  const { db } = await postgresFixture(t);
  const { pausedSearchKeys, pauseSearchKey, reserveExaSearch } = await import("./pipeline-guards");
  const { pruneResourceGuards } = await import("./resource-guards");
  const migration = readFileSync(new URL("../../../scripts/db/migrations/20261229-pipeline-guards.sql", import.meta.url), "utf8");
  await db.exec("DROP TABLE resource_budget, resource_lease, snapshot_runs");
  await db.exec(migration);
  await db.exec(migration);
  await pauseSearchKey(1, new Date(Date.now() + 60_000));
  await pauseSearchKey(2, new Date(Date.now() - 60_000));
  await pauseSearchKey(1, new Date(Date.now() - 60_000));
  assert.deepEqual([...await pausedSearchKeys()], [1]);
  assert.equal(await reserveExaSearch(), true);
  await db.exec("UPDATE resource_budget SET used=1199 WHERE bucket='snapshot:exa'");
  await pruneResourceGuards();
  const results = await Promise.all(Array.from({length: 6}, reserveExaSearch));
  assert.equal(results.filter(Boolean).length, 1);
  const counter = await db.query<{ n: number }>("SELECT used::int AS n FROM resource_budget WHERE bucket='snapshot:exa'");
  assert.equal(counter.rows[0].n, 1200);
});
