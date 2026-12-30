import assert from "node:assert/strict";
import test from "node:test";
import { collectYoutubeItems, YOUTUBE_CHANNELS } from "./youtube_source";

const GITHUB = "UC7c3Kb6jYCRj4JOHHZTxKsQ";
const OTHER = "UC8butISFwT-Wl7EV0hUK0BQ";
const channelId = (input: Parameters<typeof fetch>[0]) =>
  new URL(String(input)).searchParams.get("channel_id")!;

function video(channel: string, id: string, when = Date.now() - 60_000) {
  return '<entry><yt:channelId>' + channel + '</yt:channelId><yt:videoId>' + id +
    '</yt:videoId><title>New update</title><published>' + new Date(when).toISOString() +
    '</published><link rel="alternate" href="https://www.youtube.com/watch?v=' + id +
    '"/></entry>';
}

function feed(channel: string, entries = "", title = "Current name") {
  return new Response('<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">' +
    '<yt:channelId>' + channel.slice(2) + '</yt:channelId><title>' + title + '</title>' + entries + '</feed>');
}

test("랭킹용 GitHub 채널을 freeCodeCamp와 구분하고 채널 ID 중복을 막는다", () => {
  assert.equal(YOUTUBE_CHANNELS.find((c) => c.name === "GitHub")?.channelId, GITHUB);
  assert.equal(new Set(YOUTUBE_CHANNELS.map((c) => c.channelId)).size, YOUTUBE_CHANNELS.length);
  assert.ok(YOUTUBE_CHANNELS.every((c) => /^UC[\w-]{22}$/.test(c.channelId)));
});

test("피드의 실제 이름과 게시일을 쓰고 혼입된 채널, 미래 영상, 영상 ID가 다른 링크를 걸러낸다", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async (input) => {
    const channel = channelId(input);
    if (channel !== GITHUB) return feed(channel);
    const good = video(channel, "abc12345678");
    return feed(channel, good + good + video(OTHER, "xyz12345678") +
      video(channel, "bad12345678").replace("watch?v=bad", "watch?v=zzz") +
      video(channel, "old12345678", Date.now() - 73 * 3_600_000) +
      video(channel, "new12345678", Date.now() + 60_000), "GitHub Engineering");
  };
  const result = await collectYoutubeItems();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].feedTitle, "YouTube: GitHub Engineering");
  assert.equal(result.items[0].link, "https://www.youtube.com/watch?v=abc12345678");
});

test("503만 한 번 복구하며 장기 대기 요청, 404, 잘못된 채널은 부분 실패로 남긴다", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  const attempts = new Map<string, number>();
  const [first, wrong, slow, , missing, busy] = YOUTUBE_CHANNELS;
  let active = 0, peak = 0;
  global.fetch = async (input, init) => {
    const id = channelId(input);
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    attempts.set(id, (attempts.get(id) ?? 0) + 1);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    if (id === first.channelId && attempts.get(id) === 1) return new Response(null, { status: 503 });
    if (id === wrong.channelId) return feed(OTHER, video(OTHER, "abc12345678"));
    if (id === slow.channelId) return new Response(null, { status: 503, headers: { "Retry-After": "600" } });
    if (id === missing.channelId) return new Response(null, { status: 404 });
    if (id === busy.channelId) return new Response(null, { status: 503 });
    return feed(id, id === first.channelId ? video(id, "abc12345678") : "");
  };
  const result = await collectYoutubeItems();
  assert.ok(peak > 1 && peak <= 4);
  assert.equal(result.items.length, 1);
  assert.equal(result.partCount, YOUTUBE_CHANNELS.length);
  assert.equal(result.successfulChannels?.length, YOUTUBE_CHANNELS.length - 4);
  assert.equal(result.successfulChannels?.find(k => k.channelId === first.channelId)?.count, 1);
  assert.equal(result.successfulChannels?.some(k => k.channelId === wrong.channelId), false);
  assert.deepEqual(result.problems.map((p) => p.part), [wrong.name, slow.name, missing.name, busy.name]);
  for (const { channelId: id } of YOUTUBE_CHANNELS) {
    assert.equal(attempts.get(id), [first.channelId, busy.channelId].includes(id) ? 2 : 1);
  }
});

test("응답 크기 초과와 전체 채널 실패는 새 글 없음으로 처리하지 않는다", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async () => new Response("x", { headers: { "content-length": "5000000" } });
  await assert.rejects(collectYoutubeItems(), /parts failed.*exceeds limit/);
});

test("일부 채널 장애 뒤엔 그 채널의 마지막 성공 구간만 넓히며 추가 요청을 보내지 않는다", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  let reads = 0;
  global.fetch = async input => {
    reads++;
    const id = channelId(input);
    return feed(id, video(id, id === GITHUB ? "abc12345678" : "xyz12345678", Date.now() - 30 * 3_600_000));
  };
  const report = await collectYoutubeItems(24, id => id === GITHUB ? 36 : 24);
  assert.equal(reads, YOUTUBE_CHANNELS.length);
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].link, "https://www.youtube.com/watch?v=abc12345678");
  assert.equal(report.successfulChannels?.filter(row => row.count === 0).length, YOUTUBE_CHANNELS.length - 1);
});
