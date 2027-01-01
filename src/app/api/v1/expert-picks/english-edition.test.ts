import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";

const request = (path: string, cached = false) => new NextRequest("https://example.org/api/v1/" + path, {
  headers: cached ? { "if-modified-since": "Thu, 01 Jan 2099 00:00:00 GMT" } : {},
});

test("an old validator cannot restore a Korean promo in the English edition", async t => {
  const { db, batches } = await postgresFixture(t);
  const { GET } = await import("../promos/route");
  await db.exec(`INSERT INTO promo_contents (slug, title_ko, title_en, body_ko, body_en, enabled)
    VALUES ('ko','공지','공지','원문','원문',true),('hidden','공지','Hidden','원문','Hidden.',false)`);
  const cleared = await GET(request("promos?lang=en", true));
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), {items:[], updatedAt:null});
  assert.equal(batches.flat().length, 1);
  assert.equal((await GET(request("promos?lang=ko", true))).status, 304);
  await db.exec(`INSERT INTO promo_contents (slug, title_ko, title_en, body_ko, body_en)
    VALUES ('en','안내','News','본문','Story.')`);
  const english = await (await GET(request("promos?lang=en"))).json();
  assert.equal(english.items.length, 1);
  assert.equal(english.items[0].body, "Story.");
  assert.ok(english.updatedAt);
  assert.equal((await (await GET(request("promos"))).json()).items.length, 2);
});

test("English editorial list and detail agree on incomplete, hidden and moderated items", async t => {
  const { db } = await postgresFixture(t);
  const { GET: list } = await import("./route");
  const { GET: read } = await import("./[id]/route");
  await db.exec(`INSERT INTO expert_picks
    (id, title_ko, title_en, body_ko, body_en, body_ko_raw, enabled, author_type, status) VALUES
    (1,'첫째','English','원문','English body','private',true,'editor','visible'),
    (2,'둘째','Partial','본문','','private',true,'editor','visible'),
    (3,'셋째','셋째','본문','본문','private',true,'editor','visible'),
    (4,'넷째','Disabled','본문','Body','private',false,'editor','visible'),
    (5,'사용자','User','본문','Post','private',true,'user','visible'),
    (6,'숨김','Removed','본문','Body','private',true,'editor','hidden')`);
  const english = await list(request("expert-picks?lang=en",true));
  assert.equal(english.status,200);
  const {items} = await english.json();
  assert.deepEqual(items.map((r: {id:number}) => r.id), [1]);
  const korean = await (await list(request("expert-picks"))).json();
  assert.equal(korean.items.length,3);
  assert.equal((await list(request("expert-picks?lang=ko", true))).status,304);
  const get = (id: string, lang = "en") => read(request("expert-picks/" + id + "?lang=" + lang),
    {params: Promise.resolve({id})});
  assert.deepEqual(await (await get("1")).json(), items[0]);
  assert.doesNotMatch(JSON.stringify(items), /private|원문/);
  assert.equal((await get("2","ko")).status,200);
  for(const id of ["2","3","4","5","6"]) assert.equal((await get(id)).status,404);
  assert.equal((await get("1foo")).status,400);
});
