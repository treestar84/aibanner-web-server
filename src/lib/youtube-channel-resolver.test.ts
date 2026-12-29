import assert from "node:assert/strict";
import test from "node:test";
import { resolveYoutubeChannel } from "@/lib/youtube-channel-resolver";
import { DEFAULT_YOUTUBE_RECOMMEND_CHANNELS } from "./youtube-recommend-channels";
import { postgresFixture } from "./db/pg-test-fixture";

const CHANNEL_ID = "UCaaaaaaaaaaaaaaaaaaaaaa";

test("한글 핸들을 한 번만 해석하고 확인된 고정 ID로 다시 연다", async (t) => {
  const oldFetch = global.fetch;
  const oldKey = process.env.YOUTUBE_DATA_API_KEY;
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = oldKey;
  });
  process.env.YOUTUBE_DATA_API_KEY = "fixture";
  let handle: string | null = null;
  global.fetch = async (url) => {
    handle = new URL(String(url)).searchParams.get("forHandle");
    return Response.json({ items: [{ id: CHANNEL_ID, snippet: { title: "개발", customUrl: "@개발" } }] });
  };
  const result = await resolveYoutubeChannel("https://www.youtube.com/@" + encodeURIComponent("개발"));
  assert.equal(handle, "@개발");
  assert.equal(result.channelUrl, "https://www.youtube.com/channel/" + CHANNEL_ID);
  await assert.rejects(resolveYoutubeChannel("https://www.youtube.com/@abc%2Fdef"), /유효한/);
  await assert.rejects(resolveYoutubeChannel("UCbbbbbbbbbbbbbbbbbbbbbb"), /채널 ID/);
});

test("추천 채널의 과거 기본 링크만 보정하고 기존 운영자 이름과 수정한 핸들은 보존한다", async (t) => {
  const { db } = await postgresFixture(t);
  const {
    listYoutubeRecommendChannels, getYoutubeRecommendChannelById,
    upsertYoutubeRecommendChannel, updateYoutubeRecommendChannel,
  } = await import("./db/queries");
  const seeds = await db.query<{channel_id: string; channel_name: string; channel_handle: string; channel_url: string}>(
    "SELECT channel_id, channel_name, channel_handle, channel_url FROM youtube_recommend_channels ORDER BY id",
  );
  assert.deepEqual(seeds.rows, DEFAULT_YOUTUBE_RECOMMEND_CHANNELS.map((c) => ({
    channel_id: c.channelId, channel_name: c.name, channel_handle: c.handle,
    channel_url: "https://www.youtube.com/channel/" + c.channelId,
  })));
  const cases = [
    ["UCxj3eVTAv9KLdrowXcuCFDQ", "@builderJosh", "@builderjoshkim"],
    ["UCxZ2AlaT0hOmxzZVbF_j_Sw", "@codefactory", "@codefactory_official"],
    ["UC6xro-nRXlpa4A5UoeFKUDA", "@cursormafia", "@vibematfia"],
    ["UCfZCgp-n4yLLEaX6E30Xh4w", "@대모산개발단", "@jocodingAXpartners"],
  ];
  for (const [id, previous] of cases) {
    await db.query("UPDATE youtube_recommend_channels SET channel_handle=$2, channel_name='관리자 별칭', channel_url='https://www.youtube.com/' || $2 WHERE channel_id=$1", [id, previous]);
  }
  const rows = await listYoutubeRecommendChannels();
  for (const [id, previous, updated] of cases) {
    const row = rows.find((c) => c.channel_id === id)!;
    assert.equal(row.channel_handle, updated);
    assert.equal(row.channel_url, "https://www.youtube.com/channel/" + id);
    assert.equal(row.channel_name, "관리자 별칭");
    assert.deepEqual(await getYoutubeRecommendChannelById(row.id), row);
    const raw = await db.query("SELECT channel_handle FROM youtube_recommend_channels WHERE channel_id=$1", [id]);
    assert.deepEqual(raw.rows, [{ channel_handle: previous }]);
    await db.query("UPDATE youtube_recommend_channels SET channel_handle='@custom' WHERE channel_id=$1", [id]);
    assert.equal((await getYoutubeRecommendChannelById(row.id))?.channel_handle, "@custom");
  }
  const channel = { channelId: CHANNEL_ID, channelName: "채널 이름", channelHandle: "@creator" };
  const created = await upsertYoutubeRecommendChannel(channel);
  assert.equal(created.channel_url, "https://www.youtube.com/channel/" + CHANNEL_ID);
  await assert.rejects(updateYoutubeRecommendChannel(created.id, {
    ...channel, channelUrl: rows[0].channel_url,
  }), /채널 ID/);
  const updated = await updateYoutubeRecommendChannel(created.id, {
    ...channel, channelUrl: created.channel_url, channelHandle: "@new",
  });
  assert.equal(updated?.channel_handle, "@new");
  assert.equal(updated?.channel_url, created.channel_url);
});

test("resolveYoutubeChannel rejects unsafe channel URLs before fetch", async () => {
  let fetchCount = 0;
  const originalFetch = globalThis.fetch;
  const mockedFetch: typeof fetch = async () => {
    fetchCount += 1;
    return new Response("");
  };
  globalThis.fetch = mockedFetch;

  try {
    await assert.rejects(
      resolveYoutubeChannel(`http://www.youtube.com/channel/${CHANNEL_ID}`),
      /유효한 YouTube 채널 링크/,
    );
    await assert.rejects(
      resolveYoutubeChannel(
        "https://www.youtube.com/redirect?q=https://example.com",
      ),
      /유효한 YouTube 채널 링크/,
    );
    await assert.rejects(
      resolveYoutubeChannel("https://youtu.be/dQw4w9WgXcQ"),
      /유효한 YouTube 채널 링크/,
    );
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resolveYoutubeChannel requires a configured official Data API key", async () => {
  const originalFetch = globalThis.fetch;
  const previousKey = process.env.YOUTUBE_DATA_API_KEY;
  globalThis.fetch = async () => {
    throw new Error("fetch must not be called without an API key");
  };
  delete process.env.YOUTUBE_DATA_API_KEY;

  try {
    await assert.rejects(
      resolveYoutubeChannel(`https://www.youtube.com/channel/${CHANNEL_ID}`),
      /YOUTUBE_DATA_API_KEY/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey == null) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = previousKey;
  }
});
