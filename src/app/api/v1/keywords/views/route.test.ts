import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";

test("조회 자격·중복·카운트를 한 번에 반영하고 실패한 기록은 재시도할 수 있다", async (t) => {
  const { db, requests } = await postgresFixture(t);
  const previous = process.env.VIEW_EVENT_HMAC_SECRET;
  t.after(() => {
    if (previous === undefined) delete process.env.VIEW_EVENT_HMAC_SECRET;
    else process.env.VIEW_EVENT_HMAC_SECRET = previous;
  });
  delete process.env.VIEW_EVENT_HMAC_SECRET;
  const { POST } = await import("./route");
  const { recordKeywordViews } = await import("@/lib/db/queries");
  await db.exec(`
    INSERT INTO snapshots (snapshot_id, updated_at_utc, next_update_at_utc, publication_status)
      VALUES ('ready', NOW(), NOW(), 'completed'), ('hidden', NOW(), NOW(), 'building');
    INSERT INTO keywords (snapshot_id, keyword_id, keyword, rank)
      SELECT 'ready', 'k' || i, 'keyword', i FROM generate_series(1, 21) i;
    INSERT INTO keywords (snapshot_id, keyword_id, keyword, rank) VALUES ('hidden', 'hidden', 'hidden', 1);
  `);
  const post = (body: string) => POST(new NextRequest("https://example.test/api/v1/keywords/views", {
    method: "POST", body, headers: { "Content-Type": "application/json" },
  }));
  const request = (ids: unknown[]) => post(JSON.stringify({ ids })).then((r) => r.json());
  assert.equal((await post("{")).status, 400);
  assert.equal((await post("x".repeat(16385))).status, 413);
  assert.equal((await post('{"ids":["!",false]}')).status, 400);
  assert.equal(requests.length, 0);
  const ids = ["k2", "k1", "k1", "missing", "hidden", 5];
  assert.deepEqual(await request(ids), { ok: true, counted: 0, ignored: 2, trackingEnabled: false });
  process.env.VIEW_EVENT_HMAC_SECRET = "unit-test";
  const all = Array.from({ length: 21 }, (_, i) => "k" + (i + 1));
  assert.deepEqual(await request(all), { ok: true, counted: 20, ignored: 0, trackingEnabled: true });
  assert.deepEqual(requests, [1, 1]);
  await db.exec(`INSERT INTO snapshots (snapshot_id,pipeline_mode,updated_at_utc,next_update_at_utc)
      VALUES ('foreign','unknown',NOW(),NOW());
    INSERT INTO keywords (snapshot_id,keyword_id,keyword,rank)
      VALUES ('foreign','other','Other',1), ('ready','manual_realtime_expired','ended',22)`);
  assert.deepEqual(await request(["other", "manual_realtime_expired"]),
    { ok: true, counted: 0, ignored: 2, trackingEnabled: true });
  const bucket = new Date("2026-12-26T01:00:00Z");
  const concurrent = await Promise.all([
    recordKeywordViews(["k21", "k1", "k1", "missing"], "same", bucket),
    recordKeywordViews(["k1", "k21"], "same", bucket),
  ]);
  assert.deepEqual(concurrent[0].map((r) => r.keyword_id), ["k21", "k1"]);
  assert.equal(concurrent.flat().filter((r) => r.counted).length, 2);
  await db.exec("ALTER TABLE keyword_view_counts ADD CHECK (view_count < 3)");
  await assert.rejects(recordKeywordViews(["k1", "k2"], "another", bucket), /check constraint/);
  const count = async (table: string) => (await db.query("SELECT count(*)::int AS n FROM " + table)).rows[0];
  assert.deepEqual(await count("keyword_view_events"), { n: 22 });
  assert.deepEqual(await count("keyword_view_counts WHERE keyword_id='k2' AND view_count=1"), { n: 1 });
  await db.exec("ALTER TABLE keyword_view_counts DROP CONSTRAINT keyword_view_counts_view_count_check");
  const retried = await recordKeywordViews(["k1", "k2"], "another", bucket);
  assert.equal(retried.filter((r) => r.counted).length, 2);
  assert.deepEqual(await count("keyword_view_events"), { n: 24 });
});
