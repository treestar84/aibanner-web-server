import assert from "node:assert/strict";
import test from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { buildManualKeywordId } from "../manual-keywords";
import { postgresFixture } from "./pg-test-fixture";

test("검색은 첫 유효 항목과 출처를 한 번에 읽고 만료된 수동 항목의 출처를 반환하지 않는다", async (t) => {
  const { db, requests, batches } = await postgresFixture(t);
  const { readSearchCatalog } = await import("./search-catalog");
  assert.equal(await readSearchCatalog("news"), null);
  const manualId = buildManualKeywordId("realtime", "news");
  await db.exec(`
    INSERT INTO snapshots(snapshot_id, updated_at_utc, next_update_at_utc)
    VALUES ('earlier', NOW()-INTERVAL '1 day', NOW()), ('latest', NOW(), NOW());
    UPDATE snapshots SET created_at = NOW()-INTERVAL '1 day' WHERE snapshot_id = 'earlier';
    INSERT INTO keywords(snapshot_id, keyword_id, keyword, rank) VALUES
      ('earlier', 'normal', 'News bulletin', 1), ('latest', 'normal', 'News bulletin', 2),
      ('latest', 'empty', 'Other', 3);
    INSERT INTO sources(snapshot_id, keyword_id, type, title, url, domain, image_url, published_at_utc)
      SELECT 'latest', 'normal', 'news', 'item-' || n, 'https://example.org/' || n,
             'example.org', '', CASE WHEN n=2 THEN NOW()+INTERVAL '1 day' ELSE NOW()-INTERVAL '1 day' END
      FROM generate_series(1,101) n;
    INSERT INTO sources(snapshot_id, keyword_id, type, title, url, domain, image_url)
      VALUES ('earlier','normal','news','earlier','https://example.org/0','example.org','');
  `);
  await db.query("INSERT INTO keywords(snapshot_id, keyword_id, keyword, rank) VALUES ('latest', $1, 'News', 1)", [manualId]);
  await db.query(`INSERT INTO sources(snapshot_id,keyword_id,type,title,url,domain,image_url)
                  VALUES ('latest',$1,'news','manual','https://example.org/manual','example.org','')`, [manualId]);
  await db.exec("INSERT INTO manual_keywords(keyword, expires_at) VALUES ('news', NOW()+INTERVAL '1 hour')");
  const before = requests.length;
  const current = await readSearchCatalog("news");
  assert.equal(current?.keyword?.keyword_id, manualId);
  assert.deepEqual(current?.sources.map((source) => source.title), ["manual"]);
  assert.equal(requests.length - before, 1);
  await db.exec("UPDATE manual_keywords SET expires_at=NOW()-INTERVAL '1 minute'");
  const next = await readSearchCatalog("news");
  assert.equal(next?.keyword?.keyword_id, "normal");
  assert.equal(next?.snapshotId, "latest");
  assert.equal(next?.sources.length, 100);
  assert.equal(next?.sources[0].title, "item-1");
  assert.equal(next?.sources[99].title, "item-100");
  assert.ok(next?.sources[0].published_at_utc);
  assert.equal(next?.sources[1].published_at_utc, null);
  assert.equal(requests.length - before, 3);
  const size = requests.length;
  const exact = await readSearchCatalog("news bulletin");
  assert.deepEqual(exact?.sources.map((s) => s.title), next.sources.map((s) => s.title));
  assert.deepEqual((await readSearchCatalog("Other"))?.sources, []);
  assert.deepEqual(await readSearchCatalog("nothing"), { snapshotId: "latest", keyword: null, sources: [] });
  assert.equal(requests.length - size, 3);
  assert.ok(batches.every((batch) => batch[0].includes("statement_timeout = '750ms'")));
});

test("catalog isolates snapshots, prioritizes exact localized names and treats LIKE syntax literally", async (t) => {
  const { db, requests } = await postgresFixture(t);
  const { readSearchCatalog } = await import("./search-catalog");
  const enabled = process.env.SNAPSHOT_PUBLICATION_READS_ENABLED;
  t.after(() => {
    if (enabled === undefined) delete process.env.SNAPSHOT_PUBLICATION_READS_ENABLED;
    else process.env.SNAPSHOT_PUBLICATION_READS_ENABLED = enabled;
  });
  process.env.SNAPSHOT_PUBLICATION_READS_ENABLED = "1";
  await db.exec(`
    INSERT INTO snapshots(snapshot_id, updated_at_utc, next_update_at_utc, created_at, pipeline_mode, publication_status)
    VALUES ('ready', NOW(), NOW(), NOW()-INTERVAL '2 hours', 'realtime', 'completed'),
           ('draft', NOW(), NOW(), NOW()-INTERVAL '1 hour', 'realtime', 'building'),
           ('other', NOW(), NOW(), NOW(), 'other', 'completed');
    INSERT INTO keywords(snapshot_id, keyword_id, keyword, keyword_ko, keyword_en, rank) VALUES
      ('ready', 'broader', 'Tools Plus', '도구 모음', 'Tools Plus', 1),
      ('ready', 'exact', 'Test source', '도구', 'Tools', 9),
      ('ready', 'literal', 'rate_10%', '', '', 3),
      ('draft', 'hidden', 'Tools', '', '', 1), ('other', 'other', 'Tools', '', '', 1);
    INSERT INTO keyword_aliases(canonical_keyword_id, alias) VALUES ('exact', 'testing alias');
    INSERT INTO sources(snapshot_id, keyword_id, type, title, url, domain, image_url)
    SELECT 'ready', keyword_id, 'news', keyword, 'https://example.org/' || keyword_id, 'example.org', ''
    FROM keywords WHERE snapshot_id = 'ready';
  `);
  for (const [query, id] of [
    ["tools", "exact"], ["도구", "exact"], ["TESTING ALIAS", "exact"],
    ["%", "literal"], ["_", "literal"], ["plus", "broader"],
  ]) {
    const before = requests.length;
    const record = await readSearchCatalog(query);
    assert.equal(record?.snapshotId, "ready");
    assert.equal(record?.keyword?.keyword_id, id);
    assert.deepEqual(record?.sources.map((row) => row.url), ["https://example.org/" + id]);
    assert.equal(requests.length - before, 1);
  }
  assert.deepEqual(await readSearchCatalog("' OR true --"), { snapshotId: "ready", keyword: null, sources: [] });
});

test("catalog uses one deadline for the fallback and never fetches after expiration", async (t) => {
  const { db } = await postgresFixture(t);
  const { readSearchCatalog } = await import("./search-catalog");
  const id = buildManualKeywordId("realtime", "Tool");
  await db.exec(`
    INSERT INTO snapshots(snapshot_id, updated_at_utc, next_update_at_utc) VALUES ('live', NOW(), NOW());
    INSERT INTO keywords(snapshot_id, keyword_id, keyword, rank)
      VALUES ('live', 'normal', 'Tools', 2);
  `);
  await db.query("INSERT INTO keywords(snapshot_id, keyword_id, keyword, rank) VALUES ('live', $1, 'Tool', 1)", [id]);
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const fetch = neonConfig.fetchFunction!;
  let calls = 0;
  neonConfig.fetchFunction = async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(init.signal, controller.signal);
    const result = await fetch(url, init);
    controller.abort(new DOMException("late", "TimeoutError"));
    return result;
  };
  await assert.rejects(readSearchCatalog("Tool"), { name: "TimeoutError" });
  assert.equal(calls, 1);
  assert.equal(timeout.mock.calls.length, 1);
  assert.equal(timeout.mock.calls[0].arguments[0], 2500);
});

test("공유 별칭이 다른 제품 ID로 넘어가지 않고 과거 발행 링크와 표기는 유지된다", async t => {
  const { db } = await postgresFixture(t);
  const { readSearchCatalog } = await import("./search-catalog");
  const { getRecentKeywordNames, searchKeywordsByText, getPublicKeywordForPage } = await import("./queries");
  const { buildCanonicalIdIndex } = await import("../pipeline/keyword_identity");
  const { parseTopicIdentity } = await import("../pipeline/topic_identity");
  const enabled = process.env.SNAPSHOT_PUBLICATION_READS_ENABLED;
  process.env.SNAPSHOT_PUBLICATION_READS_ENABLED = "1";
  t.after(() => {
    if (enabled === undefined) delete process.env.SNAPSHOT_PUBLICATION_READS_ENABLED;
    else process.env.SNAPSHOT_PUBLICATION_READS_ENABLED = enabled;
  });
  await db.exec(`
    INSERT INTO snapshots(snapshot_id, updated_at_utc, next_update_at_utc, publication_status)
      VALUES ('published', NOW(), NOW(), 'completed'), ('pending', NOW(), NOW(), 'pending');
    INSERT INTO keywords(snapshot_id, keyword_id, keyword, keyword_ko, keyword_en, rank)
      VALUES ('published','cursor_api','Claude Fable 5.2','클로드 페이블 5.2','Claude Fable 5.2',3),
             ('pending','draft','Draft','미발행','Draft',1);
    INSERT INTO keyword_aliases(canonical_keyword_id, alias) VALUES
      ('cursor_api','cursor'),('cursor_api','cursor api'),('cursor_api','cursor claude fable 5.1'),
      ('cursor_api','claude fable'),('cursor_api','claudefable'),('claude_fable','claude fable');
  `);
  const history = await getRecentKeywordNames(90);
  assert.equal(history.length, 1);
  assert.equal(buildCanonicalIdIndex(history).get(parseTopicIdentity("Claude Fable 5.2").key), undefined);
  assert.equal((await readSearchCatalog("cursor"))?.keyword, null);
  assert.deepEqual(await searchKeywordsByText("cursor", "published"), []);
  assert.equal((await readSearchCatalog("클로드"))?.keyword?.keyword_id, "cursor_api");
  const original = await getPublicKeywordForPage("cursor_api", "published");
  assert.equal(original?.keyword, "Claude Fable 5.2");
  const current = await searchKeywordsByText("Claude Fable 5.2", "published");
  assert.equal(current.length, 1);
  assert.equal("registered_names" in current[0], false);
  await db.exec(`UPDATE keywords SET keyword = 'Cursor API', keyword_en = 'Cursor API', keyword_ko = '커서 API'
    WHERE snapshot_id = 'published'`);
  assert.equal((await readSearchCatalog("Claude Fable"))?.keyword, null);
  assert.deepEqual(await searchKeywordsByText("claudefable", "published"), []);
  assert.equal((await readSearchCatalog("cursor"))?.keyword?.keyword, "Cursor API");
});
