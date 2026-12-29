import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";

test("detail only recovers recent public top-ten rows for missing, unversioned IDs", async (t) => {
  const { db, batches } = await postgresFixture(t);
  const { GET } = await import("./[id]/route");
  const previous = process.env.RETENTION_KEYWORD_VIEW_DAYS;
  process.env.RETENTION_KEYWORD_VIEW_DAYS = "2";
  t.after(() => {
    if (previous === undefined) delete process.env.RETENTION_KEYWORD_VIEW_DAYS;
    else process.env.RETENTION_KEYWORD_VIEW_DAYS = previous;
  });
  await db.exec(`
    INSERT INTO snapshots (snapshot_id, pipeline_mode, updated_at_utc, next_update_at_utc, created_at, publication_status)
    SELECT id, mode, NOW(), NOW(), NOW() - age::interval, state FROM (VALUES
      ('old','realtime','2 days','completed'),
      ('earlier','realtime','12 hours','completed'),
      ('latest','realtime','2 hours','completed'),
      ('hidden','realtime','1 hour','pending'),
      ('different','other','30 minutes','completed')
    ) s(id, mode, age, state);
    INSERT INTO keywords (snapshot_id, keyword_id, keyword, rank, summary_short, summary_short_en)
    VALUES
      ('old','expired','Old',1,'old','expired'),
      ('earlier','present','Original',2,'원문','early'),
      ('earlier','popular','Popular',1,'요약','summary'),
      ('earlier','low','Low',11,'low','low'),
      ('earlier','blank','Blank',3,'   ',''),
      ('earlier','manual_realtime_ended','Manual',8,'manual','manual'),
      ('latest','present','Current',18,'',''),
      ('hidden','hidden','Hidden',3,'hidden','hidden'),
      ('different','other','Other',4,'other','other');
  `);
  const read = (id: string, suffix = "") => GET(
    new NextRequest("https://example.test/api/v1/keywords/" + id + "?lang=en" + suffix),
    { params: Promise.resolve({ id }) },
  );
  const current = await (await read("present")).json();
  assert.equal(current.snapshotId, "latest");
  assert.equal(current.rank, 18);
  assert.equal(current.summary, "");
  const earlier = await (await read("present", "&snapshotId=earlier")).json();
  assert.equal(earlier.snapshotId, "earlier");
  assert.equal(earlier.summary, "early");
  for (const version of ["latest", "invalid", "", "%20", "x".repeat(101)]) {
    assert.equal((await read("popular", "&snapshotId=" + version)).status, 404);
  }
  assert.equal((await read("hidden", "&snapshotId=hidden")).status, 404);
  assert.equal((await read("other", "&snapshotId=different")).status, 404);
  assert.equal(batches.flat().filter(q => q.includes("k.rank BETWEEN")).length, 0);

  const recovered = await read("popular");
  assert.match(recovered.headers.get("cache-control") ?? "", /no-store/);
  const body = await recovered.json();
  assert.equal(body.id, "popular");
  assert.equal(body.snapshotId, "earlier");
  assert.equal(body.summary, "summary");
  for (const id of ["low", "expired", "blank", "manual_realtime_ended", "missing", "hidden", "other"]) {
    assert.equal((await read(id)).status, 404, id);
  }
  // 운영 DB가 publication_status 도입 전이어도 두 조회 모두 성공한다.
  await db.exec("ALTER TABLE snapshots DROP COLUMN publication_status");
  assert.equal((await read("popular")).status, 200);
  assert.equal((await read("popular", "&snapshotId=earlier")).status, 200);
});
