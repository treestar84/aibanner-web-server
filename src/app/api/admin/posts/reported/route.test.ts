import assert from "node:assert/strict";
import test from "node:test";
import { postgresFixture } from "@/lib/db/pg-test-fixture";
import { NextRequest } from "next/server";

test("pending reports never load for missing credentials and stay out of shared caches", async (t) => {
  const { requests } = await postgresFixture(t);
  const { GET } = await import("./route");
  const response = await GET(new NextRequest("http://localhost/api/admin/posts/reported"));
  assert.ok([401,503].includes(response.status));
  assert.equal(requests.length,0);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.doesNotMatch(await response.text(), /reporter_device_id|body_ko/);
});
