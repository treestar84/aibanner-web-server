import test from "node:test";
import assert from "node:assert/strict";
import { postgresFixture } from "./pg-test-fixture";
import { buildFreshness } from "../api/freshness";

test("최신 공개와 당일 발행 이력을 함께 읽되 빈 회차와 미완료 회차는 제외한다", async t => {
  const { db, requests } = await postgresFixture(t);
  const { getLatestSnapshotWithKeywords } = await import("./queries");
  await db.exec(`
    ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS publication_status text DEFAULT 'completed';
    INSERT INTO snapshots(snapshot_id,updated_at_utc,next_update_at_utc,created_at,publication_status)
    SELECT id, u::timestamptz, '2026-12-31 00:10Z', u::timestamptz, state FROM (VALUES
      ('hidden','2026-12-30 00:12Z','pending'), ('empty','2026-12-30 02:12Z','completed'),
      ('first','2026-12-30 06:07Z','completed'), ('second','2026-12-30 09:15Z','completed')
    ) AS s(id,u,state);
    INSERT INTO keywords(snapshot_id,keyword_id,keyword,rank,delta_rank,is_new,score)
      SELECT snapshot_id, 'item','Item',1,0,true,1 FROM snapshots WHERE snapshot_id <> 'empty';
  `);
  for (const mode of ["realtime", undefined] as const) {
    const initial = requests.length;
    const latest = await getLatestSnapshotWithKeywords(mode,true);
    assert.equal(requests.length - initial, 1);
    assert.equal(latest?.snapshot_id, "second");
    assert.equal(latest?.publication_times?.length, 2);
    const state = buildFreshness(latest!.updated_at_utc, latest!.next_update_at_utc,
      new Date("2026-12-30T12:00:00Z"), latest!.publication_times);
    assert.equal(state.coverage?.missed, 2);
  }
});
