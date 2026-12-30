import assert from "node:assert/strict";
import test from "node:test";
import { evidenceId } from "./evidence_id";
import { postgresFixture } from "../db/pg-test-fixture";

test("article order, duplicated links and campaign parameters do not replace the evidence", () => {
  const a = "https://news.test/article?id=1";
  const b = "https://news.test/article?id=2";
  assert.equal(evidenceId([]), undefined);
  assert.equal(evidenceId(["not a URL", "file:///invalid"]), undefined);
  assert.match(evidenceId([a])!, /^[a-f0-9]{64}$/);
  assert.equal(evidenceId([a, b]), evidenceId([b, a + "&utm_source=test#main", b + "&gclid=1"]));
  assert.notEqual(evidenceId([a]), evidenceId([a, b]));
  assert.notEqual(evidenceId([a + "#article-9"]), evidenceId([a + "#article-99"]));
});

test("evidence is confined to the requested edition and topic in a single query", async t => {
  const { db, requests } = await postgresFixture(t);
  const { getTopKeywordsWithEvidence } = await import("../db/queries");
  await db.exec(`
    INSERT INTO snapshots (snapshot_id,pipeline_mode,updated_at_utc,next_update_at_utc)
      VALUES ('one','realtime',NOW(),NOW()),('two','realtime',NOW(),NOW());
    INSERT INTO keywords (snapshot_id,keyword_id,keyword,rank,summary_short,summary_short_en)
      VALUES ('one','id','Title',1,'제목','title'),('one','other','Other',2,'',''),('two','id','Title',2,'','');
    INSERT INTO sources (snapshot_id,keyword_id,type,title,url,domain,image_url)
      VALUES ('one','id','news','A','https://example.org/a','example.org','a'),
             ('two','id','news','B','https://example.org/b','example.org','b');
  `);
  const rows = await getTopKeywordsWithEvidence("one", 10);
  assert.deepEqual(rows.map(x => x.evidence_urls), [["https://example.org/a"], []]);
  assert.deepEqual(requests, [1]);
});
