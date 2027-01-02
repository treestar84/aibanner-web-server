import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "@/lib/db/pg-test-fixture";

test("only linked community uploads reach publishing and invalid images do not count against the author", async t => {
  const { db } = await postgresFixture(t);
  // Production has the existing per-day quota but no ownership registry.
  await db.exec("DROP TABLE uploaded_images");
  const settings = { BLOB_STORE_ID: "store_Fixtures", UPLOAD_RESOURCE_GUARDS_ENABLED: "0",
    UPLOAD_OWNERSHIP_ENFORCEMENT_ENABLED: "0" };
  for (const [name, value] of Object.entries(settings)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const token = randomUUID();
  await db.query(`INSERT INTO device_principals(device_id,post_token_hash,nickname,first_seen_at,points_total)
    VALUES ('fixture-writer', $1, 'fixture', NOW() - INTERVAL '8 days', 800)`,
    [createHash("sha256").update(token).digest("hex")]);
  const { POST } = await import("./route");
  const submit = (imageUrl: string) => POST(new NextRequest("https://app.test/api/v1/posts", {
    method: "POST", headers: { authorization: "Bearer " + token },
    body: JSON.stringify({body: "test post", imageUrl}),
  }));
  const root = "https://fixtures.public.blob.vercel-storage.com/";
  const path = "community-posts/1798915255000-legacy.png";
  for (const url of [root.replace("fixtures", "other") + path, root + "expert-picks/cover.webp"]) {
    assert.equal((await submit(url)).status, 400);
  }
  const before = await db.query("SELECT last_post_at FROM device_principals");
  assert.deepEqual(before.rows, [{last_post_at: null}]);
  const valid = [root + path, root + "community-posts/" + randomUUID() + ".webp", ""];
  for (const url of valid) {
    if (!url) delete process.env.BLOB_STORE_ID;
    const res = await submit(url);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  }
  const after = await db.query<{image_url: string}>("SELECT image_url FROM expert_picks ORDER BY id");
  assert.deepEqual(after.rows.map(item => item.image_url), valid);
});
