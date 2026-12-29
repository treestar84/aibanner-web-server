import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { neonConfig } from "@neondatabase/serverless";

test("타는중 각 항목에는 그 요약과 출처가 저장된 실제 회차를 내려 준다", async (t) => {
  const previous = process.env.DATABASE_URL;
  const original = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  t.after(() => {
    neonConfig.fetchFunction = original;
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const latest = "20261226_2151_KST";
  const older = "20261225_1446_KST";
  const responses: Record<string, string>[][] = [
    [{ snapshot_id: latest, pipeline_mode: "realtime", updated_at_utc: "2026-12-26T12:51:38Z" }],
    [
      { keyword_id: "from-earlier", keyword: "Earlier", snapshot_id: older, summary_short: "이전 회차 기사" },
      { keyword_id: "from-latest", keyword: "Latest", snapshot_id: latest, summary_short: "최신 회차 기사" },
    ],
    [],
  ];
  neonConfig.fetchFunction = async () => {
    const rows = responses.shift()!;
    const names = Object.keys(rows[0] ?? {});
    return Response.json({
      fields: names.map((name) => ({ name, dataTypeID: 25 })),
      rows: rows.map((row) => names.map((name) => row[name])),
    });
  };
  const { GET } = await import("./route");
  const response = await GET(new NextRequest("https://example.org/api/v1/trends/hot?lang=ko"));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.snapshotId, latest);
  assert.equal(data.items[0].snapshotId, older);
  assert.equal(data.items[1].snapshotId, latest);
});
