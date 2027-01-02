import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";
import { hashAdminPassword } from "@/lib/admin-auth";

test("community reports are reviewable from the first report without weakening automatic thresholds", async (t) => {
  const { db } = await postgresFixture(t);
  const migration = readFileSync("scripts/db/migrations/20270102-community-review.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration);
  for (const name of ["writer","new","one","two","three","four","five","six"]) {
    const hash = createHash("sha256").update(name).digest("hex");
    await db.query("INSERT INTO device_principals(device_id,post_token_hash,nickname,first_seen_at,tier) VALUES ($1,$2,$3,NOW()-$4::interval,5)",
      ["device-"+name,hash,name,name==="new" ? "1 day":"8 days"]);
  }
  await db.exec(`INSERT INTO expert_picks(id,author_type,author_device_id,body_ko,body_ko_raw,image_url) VALUES
    (10,'user','device-writer','body','original','https://fixtures.public.blob.vercel-storage.com/community-posts/file.png'),
    (11,'editor',NULL,'editor title','body',''),
    (12,'user',NULL,'admin','body',''),
    (13,'user','device-writer','body','test','https://example.org/tracking'),
    (14,'user','device-writer','old','removed','')`);
  const { POST } = await import("./route");
  const { GET } = await import("@/app/api/admin/posts/reported/route");
  const { POST: resolve } = await import("@/app/api/admin/posts/[id]/resolve/route");
  const env = {BLOB_STORE_ID:"store_fixtures", ADMIN_PASSWORD_HASH:await hashAdminPassword("fixture","test"), ADMIN_PASSWORD_SALT:"test",ADMIN_BASIC_USER:"reviewer"};
  for (const [key,value] of Object.entries(env)) {
    const prev = process.env[key];
    process.env[key]=value;
    t.after(()=>{ if(prev===undefined) delete process.env[key]; else process.env[key]=prev; });
  }
  const admin = "Basic " + btoa("reviewer:fixture");
  const request = (auth:string, body?:unknown) => new NextRequest("http://localhost/test",{
    headers:{authorization:auth}, method: body===undefined ? "GET":"POST", body: JSON.stringify(body),
  });
  const params = (id:string) => ({params:Promise.resolve({id})});
  const submit = (name:string, target?:string, id="10") =>
    POST(request("Bearer "+name, {reason:"inappropriate", target}),params(id));
  const list = async () => {
    const res = await GET(request(admin));
    assert.equal(res.status,200);
    assert.match(res.headers.get("cache-control")??"",/no-store/);
    const {items} = await res.json();
    assert.doesNotMatch(JSON.stringify(items),/device-|reporter_device_id|author_device_id/);
    return items as Record<string,unknown>[];
  };
  const decide = (item:Record<string,unknown>,action:string) =>
    resolve(request(admin,{action,revision:item.revision,status:item.status,version:item.version}),params(String(item.id)));
  assert.equal((await GET(request(""))).status,401);
  assert.equal((await resolve(request("",{action:"remove"}),params("10"))).status,401);
  assert.equal((await submit("bad")).status,401);
  assert.equal((await submit("new","invalid")).status,400);
  assert.equal((await POST(request("Bearer new",["post"]),params("10"))).status,400);
  assert.equal((await POST(request("Bearer new",{reason:"X".repeat(2050)}),params("10"))).status,413);
  assert.equal((await submit("new","post","10suffix")).status,400);
  assert.equal((await submit("new","post","11")).status,404);
  assert.equal((await submit("new","image","12")).status,404);
  assert.equal((await submit("writer","author")).status,404);
  assert.equal((await submit("new","post","9999")).status,404);
  assert.deepEqual(await list(),[]);
  const first=await submit("new");
  assert.equal(first.status,200);
  assert.equal((await first.json()).reportCount,0);
  const [early] = await list();
  assert.equal(early.pending,1);
  assert.equal(early.posts,1);
  assert.equal(early.status,"visible");
  assert.equal((await submit("new","post")).status,409);
  assert.equal((await submit("one","author")).status,200);
  assert.equal((await decide(early,"remove")).status,409);
  const [author] = await list();
  assert.equal(author.authors,1);
  assert.equal(author.report_count,0);
  assert.equal((await decide(author,"restore")).status,409);
  assert.equal((await submit("one","image")).status,200);
  assert.equal((await submit("one","post")).status,200);
  assert.equal((await submit("one","image")).status,409);
  const [expanded]=await list();
  assert.equal(expanded.images,1);
  assert.equal(expanded.posts,2);
  assert.equal(expanded.pending,2);
  assert.equal(expanded.report_count,1);
  assert.ok(expanded.image_url);
  assert.equal((await decide(expanded,"dismiss")).status,200);
  assert.deepEqual(await list(),[]);
  assert.equal((await decide(expanded,"remove")).status,409);
  for (const name of ["two","three","four"]) assert.equal((await submit(name)).status,200);
  const [hidden]=await list();
  assert.equal(hidden.status,"hidden_by_report");
  assert.equal(hidden.report_count,3);
  assert.equal((await submit("four","post")).status,409);
  assert.equal((await submit("six")).status,200);
  assert.equal((await decide(hidden,"restore")).status,409);
  const [additional] = await list();
  assert.equal(additional.report_count,4);
  assert.deepEqual((await db.query("SELECT report_count FROM expert_picks WHERE id=10")).rows,[{report_count:4}]);
  assert.equal((await decide(additional,"restore")).status,200);
  assert.deepEqual(await list(),[]);
  await submit("five","image");
  const [reopened]=await list();
  assert.equal(reopened.status,"visible");
  assert.equal(reopened.report_count,1);
  assert.equal((await decide(reopened,"ban")).status,200);
  assert.equal((await decide(reopened,"ban")).status,409);
  const [banned]=await list();
  assert.equal(banned.banned_permanently,true);
  assert.equal((await decide(banned,"remove")).status,200);
  assert.equal((await decide(banned,"remove")).status,409);
  assert.equal((await submit("one","author")).status,404);
  assert.deepEqual((await db.query("SELECT device_id FROM point_ledger WHERE action='accurate_report'")).rows,[{device_id:"device-five"}]);
  assert.equal((await db.query("SELECT id FROM moderation_log WHERE actor='system'")).rows.length,1);
  assert.equal((await db.query("SELECT id FROM moderation_log WHERE actor='admin'")).rows.length,4);
  await submit("two","author","13");
  const [other]=await list();
  assert.equal(other.image_url,"");
  await db.exec("UPDATE expert_picks SET version=version+1 WHERE id=13");
  assert.equal((await decide(other,"remove")).status,409);
  await submit("one","author","14");
  await db.exec("UPDATE expert_picks SET status='removed_by_author' WHERE id=14");
  const removed=(await list()).find((i)=>i.id===14)!;
  assert.equal((await decide(removed,"restore")).status,409);
  assert.equal((await decide(removed,"dismiss")).status,200);
  assert.deepEqual((await db.query("SELECT status FROM expert_picks WHERE id=14")).rows,[{status:"removed_by_author"}]);
});
