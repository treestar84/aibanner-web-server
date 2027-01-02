import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";
import { hashAdminPassword } from "@/lib/admin-auth";

test("admin resolution rejects unknown, ambiguous and unversioned decisions before writes",async (t) => {
  const { requests } = await postgresFixture(t);
  const { POST } = await import("./route");
  const config={ADMIN_PASSWORD_HASH:await hashAdminPassword("fixture","salt"),ADMIN_PASSWORD_SALT:"salt",ADMIN_BASIC_USER:"review"};
  for(const [name,value] of Object.entries(config)) {
    const old = process.env[name];
    process.env[name]=value;
    t.after(()=>{if(old===undefined) delete process.env[name]; else process.env[name]=old;});
  }
  const decide=(id:string,data:unknown)=>POST(new NextRequest("http://localhost/api/admin/posts/1/resolve",{
    headers:{authorization:"Basic "+btoa("review:fixture")},method:"POST",body:JSON.stringify(data),
  }),{params:Promise.resolve({id})});
  const review={action:"remove",status:"visible",version:1,revision:2};
  assert.equal((await decide("1suffix",review)).status,400);
  assert.equal((await decide("1",{...review,action:"delete"})).status,400);
  assert.equal((await decide("1",{action:"remove"})).status,400);
  assert.equal((await decide("1",{...review,revision:-1})).status,400);
  assert.equal(requests.length,0);
  assert.equal((await decide("1",review)).status,404);
});
