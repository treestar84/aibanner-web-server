import assert from "node:assert/strict";
import test from "node:test";
import { postgresFixture } from "../db/pg-test-fixture";
import { parseYouTubeIsoDurationSeconds } from "@/lib/youtube-video-type";

test("parseYouTubeIsoDurationSeconds uses official Data API duration values", () => {
  assert.equal(parseYouTubeIsoDurationSeconds("PT52S"), 52);
  assert.equal(parseYouTubeIsoDurationSeconds("PT1M30S"), 90);
  assert.equal(parseYouTubeIsoDurationSeconds("PT2H3M4S"), 7384);
  assert.equal(parseYouTubeIsoDurationSeconds("invalid"), null);
});

test("추천 영상의 채널별 실패와 새 글 없음, 정상 영상을 구분해 한 번에 저장한다", async (t) => {
  const { db, requests } = await postgresFixture(t);
  const originalFetch = global.fetch;
  const key = process.env.YOUTUBE_DATA_API_KEY;
  t.after(() => {
    global.fetch = originalFetch;
    if (key === undefined) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = key;
  });
  await db.exec(`
    DELETE FROM youtube_recommend_channels;
    INSERT INTO youtube_recommend_channels (channel_id,channel_name,channel_url)
      SELECT 'c' || i, '채널 ' || i, 'https://example.test/' || i FROM generate_series(1, 8) AS i;
  `);
  const { collectAndStoreYoutubeRecommendations: collect } = await import("./youtube_recommend_source");
  delete process.env.YOUTUBE_DATA_API_KEY;
  assert.equal((await collect()).status, "disabled");
  assert.equal(requests.length, 0);
  process.env.YOUTUBE_DATA_API_KEY = "fixture-credential";

  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const upload = (id: string, title = "오늘 영상", publishedAt = ago(1)) => ({
    contentDetails: { videoId: id, videoPublishedAt: publishedAt },
    snippet: { title },
  });
  let phase: "mixed" | "refresh" | "empty" | "outage" = "mixed";
  let active = 0;
  let peak = 0;
  const requestedIds: string[] = [];
  global.fetch = async (input) => {
    peak = Math.max(++active, peak);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    const url = new URL(String(input));
    const id = url.searchParams.get("id");
    if (phase === "outage" || (phase === "mixed" && id === "c1")) {
      return Response.json({ error: { message: "fixture-credential" } }, { status: 403 });
    }
    if (url.pathname.endsWith("/channels")) {
      if (phase === "mixed" && id === "c2") return Response.json({ items: [] });
      return Response.json({ items: [{ contentDetails: { relatedPlaylists: { uploads: id } } }] });
    }
    if (url.pathname.endsWith("/playlistItems")) {
      const list = url.searchParams.get("playlistId");
      if (phase === "mixed" && list === "c3") return Response.json({ invalid: true });
      if (phase === "empty" || list !== "c4") return Response.json({ items: [] });
      if (phase === "refresh") return Response.json({ items: [upload("a1234567890", "수정한 제목")] });
      return Response.json({ items: [
        upload("a1234567890"), upload("a1234567890"), upload("b1234567890"),
        upload("c1234567890"), upload("bad id"), upload("d1234567890", " "),
        upload("e1234567890", "예약", ago(-1)), upload("f1234567890", "예전", ago(90)),
        upload("g1234567890", "오류", "invalid"),
      ] });
    }
    if (!url.pathname.endsWith("/videos")) throw new Error("Unexpected endpoint");
    requestedIds.push(id ?? "");
    if (phase === "refresh") return Response.json({ items: [{ id: "a1234567890" }] });
    return Response.json({ items: [
      { id: "a1234567890", contentDetails: { duration: "PT10M15S" } },
      { id: "b1234567890", contentDetails: { duration: "PT40S" } },
    ] });
  };
  const mixed = await collect();
  assert.equal(peak, 4);
  assert.deepEqual(requestedIds, ["a1234567890,b1234567890,c1234567890"]);
  assert.deepEqual(mixed, {
    status: "partial", channels: 8, failedChannels: 3, inserted: 2, skipped: 6, unknownDuration: 0,
  });
  assert.deepEqual(requests, [1, 2]); // 채널 조회 후 영상과 성공 이력을 한 트랜잭션으로 등록
  const savedStates = () => db.query<{ source_key: string; last_item_count: number }>(
    "SELECT source_key, last_item_count FROM source_ingestion_state WHERE source_key LIKE 'recommend:youtube:%' ORDER BY 1",
  );
  const first = (await savedStates()).rows;
  assert.equal(first.length, 5);
  assert.equal(first.find(r => r.source_key.endsWith(":c4"))?.last_item_count, 2);
  assert.ok(first.every(r => !/:c[123]$/.test(r.source_key)));
  const stored = async () => (await db.query(
    "SELECT video_type, duration_seconds, title FROM youtube_videos ORDER BY video_id",
  )).rows;
  assert.deepEqual(await stored(), [
    { video_type: "longform", duration_seconds: 615, title: "오늘 영상" },
    { video_type: "shorts", duration_seconds: 40, title: "오늘 영상" },
  ]);
  phase = "refresh";
  const refreshed = await collect();
  assert.equal(refreshed.unknownDuration, 1);
  assert.deepEqual((await stored())[0], { video_type: "longform", duration_seconds: 615, title: "수정한 제목" });
  phase = "empty";
  assert.equal((await collect()).status, "empty");
  const healthy = (await savedStates()).rows;
  assert.equal(healthy.length, 8);
  assert.ok(healthy.every(r => r.last_item_count === 0));
  phase = "outage";
  const outage = await collect();
  assert.equal(outage.status, "failed");
  assert.equal(outage.failedChannels, 8);
  assert.doesNotMatch(JSON.stringify(outage), /credential/);
  assert.deepEqual(requests, [1, 2, 1, 2, 1, 1, 1]);
  assert.deepEqual((await savedStates()).rows, healthy);
  assert.equal((await stored()).length, 2);
});
