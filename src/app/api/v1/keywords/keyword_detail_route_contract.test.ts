import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";

test("unversioned detail follows the last valid summary and its sources without overriding explicit versions", async (t) => {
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
      ('earlier','marlin_4b','Marlin-4B',5,'이전 요약','first summary'),
      ('latest','marlin_4b','Marlin-4B',15,'',''),
      ('earlier','untranslated','Research',6,'한국어만',''),
      ('latest','grouped','Grouped',17,'현재 요약','current detail'),
      ('earlier','popular','Popular',1,'요약','summary'),
      ('earlier','low','Low',11,'low','low'),
      ('earlier','blank','Blank',3,'   ',''),
      ('earlier','manual_realtime_ended','Manual',8,'manual','manual'),
      ('latest','present','Current',18,'',''),
      ('hidden','hidden','Hidden',3,'hidden','hidden'),
      ('different','other','Other',4,'other','other');
    INSERT INTO sources (snapshot_id, keyword_id, type, title, url, domain, image_url) VALUES
      ('earlier','marlin_4b','news','earlier','https://example.org/first','example.org','/first.png'),
      ('earlier','marlin_4b','news','malformed','https://reader@example.org/ambiguous','example.org','/unsafe.png'),
      ('latest','marlin_4b','news','latest','https://example.org/second','example.org','/second.png');
  `);
  const read = (id: string, suffix = "") => GET(
    new NextRequest("https://example.test/api/v1/keywords/" + id + "?lang=en" + suffix),
    { params: Promise.resolve({ id }) },
  );
  await db.exec("UPDATE keywords SET bullets_ko = '[\"#한국어\"]', bullets_en = '' WHERE keyword_id = 'untranslated'");
  const untranslated = await (await read("untranslated", "&snapshotId=earlier")).json();
  assert.equal(untranslated.summary, "English summary unavailable.");
  assert.deepEqual(untranslated.bullets, []);
  const current = await (await read("present", "&snapshotId=latest")).json();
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

  const { getPublicKeywordForPage } = await import("@/lib/db/queries");
  const web = await getPublicKeywordForPage("marlin_4b", null);
  assert.equal(web?.snapshot_id, "earlier");
  for (const lang of ["en", "ko"]) {
    const request = new NextRequest("https://example.test/api/v1/keywords/marlin_4b?lang=" + lang);
    const result = await GET(request, { params: Promise.resolve({ id: "marlin_4b" }) });
    assert.match(result.headers.get("cache-control") ?? "", /no-store/);
    const story = await result.json();
    assert.equal(story.rank, 5);
    assert.equal(story.snapshotId, web?.snapshot_id);
    assert.equal(story.summary, lang === "ko" ? web?.summary_short : web?.summary_short_en);
    assert.equal(story.sources[0].items.length, 1);
    assert.equal(story.sources[0].items[0].url, "https://example.org/first");
  }
  const fixed = await (await read("marlin_4b", "&snapshotId=latest")).json();
  assert.equal(fixed.rank, 15);
  assert.equal(fixed.summary, "");
  assert.equal(fixed.sources[0].items[0].url, "https://example.org/second");
  assert.equal((await (await read("grouped")).json()).summary, "current detail");
  assert.equal((await read("present")).status, 404, "ID now denotes a different name");
  assert.equal((await read("expired", "&snapshotId=old")).status, 200);
  assert.equal(await getPublicKeywordForPage("expired", null), null);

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
