import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { neonConfig } from "@neondatabase/serverless";

test("top and meta expire at the next slot and refresh quickly while publication is pending", async (t) => {
  const previous = process.env.DATABASE_URL;
  const original = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  t.after(() => {
    neonConfig.fetchFunction = original;
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  let next = "";
  let snapshotPending = false;
  neonConfig.fetchFunction = async () => {
    const fields = ["snapshot_id", "pipeline_mode", "updated_at_utc", "next_update_at_utc"];
    const rows = snapshotPending ? [["fixture", "realtime", "2027-01-02T02:21:18Z", next]] : [];
    snapshotPending = false;
    return Response.json({ fields: fields.map(name => ({ name, dataTypeID: 25 })), rows });
  };

  const meta = await import("./meta/route");
  const top = await import("./trends/top/route");
  const scheduled = Date.parse("2027-01-02T04:10:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: scheduled + 616_000 });
  for (const [path, get] of [["meta", meta.GET], ["trends/top", top.GET]] as const) {
    for (const lang of ["ko", "en"]) {
      for (const [offset, expected] of [
        [-616, "public, s-maxage=60, stale-while-revalidate=15"],
        [-891, "public, s-maxage=9"],
        [9, "public, s-maxage=9"],
        [3600, "public, s-maxage=300, stale-while-revalidate=60"],
      ] as const) {
        next = new Date(Date.now() + offset * 1000).toISOString();
        snapshotPending = true;
        const response = await get(new NextRequest(`https://example.org/api/v1/${path}?lang=${lang}`));
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.nextUpdateAt, next);
        assert.equal(body.freshness.generatedAt, new Date().toISOString());
        assert.equal(response.headers.get("Cache-Control"), expected, path + " " + lang + " " + offset);
      }
    }
  }
});
