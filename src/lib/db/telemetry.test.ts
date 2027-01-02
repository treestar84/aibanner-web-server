import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { postgresFixture } from "./pg-test-fixture";
import { parseErrorItems, parseEventItems } from "../api/client_reports";

test("오류·이벤트 전송 실패는 부분 집계와 방문자 수를 남기지 않는다", async (t) => {
  const { db } = await postgresFixture(t);
  const { recordClientErrors, recordAnalyticsEvents } = await import("./telemetry");
  const flag = process.env.TELEMETRY_BATCH_WRITES_ENABLED;
  t.after(() => {
    if (flag === undefined) delete process.env.TELEMETRY_BATCH_WRITES_ENABLED;
    else process.env.TELEMETRY_BATCH_WRITES_ENABLED = flag;
  });
  const meta = {
    clientId: "synthetic-client", platform: "android", appVersion: "test", osVersion: "", deviceModel: "",
  };
  const error = { fingerprint: "a", message: "sample", isFatal: false, count: 2 };
  const event = { name: "app_open", count: 3 };
  const totals = async () => (await db.query(`
    SELECT (SELECT COALESCE(SUM(count), 0)::int FROM client_error_groups) AS errors,
      (SELECT COALESCE(SUM(count), 0)::int FROM analytics_event_daily) AS events,
      (SELECT COUNT(*)::int FROM analytics_client_daily) AS visitors
  `)).rows[0];
  await db.exec(`
    ALTER TABLE client_error_groups ADD CONSTRAINT reject_last CHECK (fingerprint <> 'reject');
    ALTER TABLE analytics_event_daily ADD CONSTRAINT reject_last CHECK (name <> 'reject');
  `);
  for (const mode of ["0", "1"]) {
    process.env.TELEMETRY_BATCH_WRITES_ENABLED = mode;
    await db.exec("TRUNCATE client_error_groups, analytics_event_daily, analytics_client_daily");
    assert.equal(await recordAnalyticsEvents(meta, parseEventItems([{ name: "invalid name" }])), 0);
    assert.deepEqual(await totals(), { errors: 0, events: 0, visitors: 0 });
    await assert.rejects(recordClientErrors(meta, parseErrorItems([error, {
      ...error, fingerprint: "reject",
    }])), /reject_last/);
    await assert.rejects(recordAnalyticsEvents(meta, parseEventItems([event, {
      ...event, name: "reject",
    }])), /reject_last/);
    assert.deepEqual(await totals(), { errors: 0, events: 0, visitors: 0 });
    assert.equal(await recordClientErrors(meta, parseErrorItems([error, {
      ...error, isFatal: true, count: 1,
    }])), 2);
    assert.equal(await recordAnalyticsEvents(meta, parseEventItems([event, event])), 1);
    assert.deepEqual(await totals(), { errors: 3, events: 6, visitors: 1 });
    const result = await db.query<{ is_fatal: boolean }>("SELECT is_fatal FROM client_error_groups");
    assert.equal(result.rows[0].is_fatal, true);
    const { POST: errors } = await import("@/app/api/v1/client-errors/route");
    const { POST: events } = await import("@/app/api/v1/events/route");
    const post = (route: typeof errors, body: object) => route(new NextRequest("https://example.test/api", {
      method: "POST", body: JSON.stringify({ ...meta, requireFullAck: true, ...body }),
    }));
    const reports = Array.from({ length: 30 }, (_, i) => ({ fingerprint: "fp" + i, message: "report", count: 1 }));
    const names = Array.from({ length: 51 }, (_, i) => ({ name: "screen_" + i, count: 1 }));
    for (const response of [
      await post(errors, { errors: reports }),
      await post(events, { events: names }),
      await post(errors, { errors: [reports[0], { fingerprint: "bad" }] }),
      await post(events, { events: [names[0], { name: "not valid" }] }),
    ]) {
      assert.equal(response.status, 400);
      assert.equal((await response.json()).accepted, 0);
    }
    assert.deepEqual(await totals(), { errors: 3, events: 6, visitors: 1 });
    for (const batch of [reports.slice(0, 20), reports.slice(20)]) {
      assert.deepEqual(await (await post(errors, { errors: batch })).json(), { ok: true, accepted: batch.length });
    }
    for (const batch of [names.slice(0, 50), names.slice(50)]) {
      assert.deepEqual(await (await post(events, { events: batch })).json(), { ok: true, accepted: batch.length });
    }
    assert.deepEqual(await totals(), { errors: 33, events: 57, visitors: 1 });
    const legacy = await post(errors, { requireFullAck: false, errors: reports });
    assert.deepEqual(await legacy.json(), { ok: true, accepted: 20 });
    const diagnostic = await post(errors, { requireFullAck: false, errors: [
      { fingerprint: "old-test", message: "FormatException: secret",
        stack: "#0 fetch (package:ai_trend_news/app/main.dart:8:1)\nfile:/user/private\nhttps://example.org?q=secret" },
      { fingerprint: "old-invalid", message: "secret", stack: "token=secret" },
    ] });
    assert.deepEqual(await diagnostic.json(), { ok: true, accepted: 2 });
    assert.deepEqual((await db.query("SELECT message, sample_stack FROM client_error_groups WHERE fingerprint LIKE 'old-%' ORDER BY fingerprint")).rows, [
      { message: "Unknown", sample_stack: "" },
      { message: "FormatException", sample_stack: "package:ai_trend_news/app/main.dart:8:1" },
    ]);
  }
});
