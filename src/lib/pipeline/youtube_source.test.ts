import assert from "node:assert/strict";
import test from "node:test";
import { collectYoutubeItems, YOUTUBE_CHANNELS, youtubeRetryDelay } from "./youtube_source";

import { AllPartsFailed } from "./source_report";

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

test("503 재요청은 채널별로 분산하고 길거나 잘못된 대기 지시는 보류한다", () => {
  const ids = YOUTUBE_CHANNELS.slice(0, 4).map((c) => c.channelId);
  const now = Date.parse("2027-01-01T01:00:00Z");
  assert.deepEqual(ids.map(id => youtubeRetryDelay(id, null)), [350,525,700,875]);
  assert.equal(youtubeRetryDelay(ids[3], "1"), 1500);
  assert.equal(youtubeRetryDelay(ids[0], new Date(now + 1000).toUTCString(), now), 1000);
  for (const value of ["2","-1","foo","1.5",new Date(now+2000).toUTCString()]) {
    assert.equal(youtubeRetryDelay(ids[0], value, now), null);
  }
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
  assert.equal(result.activity?.attempts, YOUTUBE_CHANNELS.length + 2);
  assert.equal(result.activity?.first503, 3);
  assert.equal(result.activity?.retried, 2);
  assert.equal(result.activity?.recovered, 1);
  assert.equal(result.activity?.retryDeferred, 1);
  assert.equal(result.activity?.retryDelayMs, 875);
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

test("두 번째 200도 피드 검증까지 통과해야 복구다. 빈 피드는 정상으로 센다", async t => {
  const calls = new Set<string>();
  const [quiet, invalid] = YOUTUBE_CHANNELS;
  t.mock.method(global, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const id = channelId(input);
    if ([quiet.channelId, invalid.channelId].includes(id) && !calls.has(id)) {
      calls.add(id);
      return new Response(null, { status: 503, headers: { "Retry-After": "0" } });
    }
    return feed(id === invalid.channelId ? OTHER : id);
  });
  const result = await collectYoutubeItems();
  assert.equal(result.activity?.retried, 2);
  assert.equal(result.activity?.retryHttpOk, 2);
  assert.equal(result.activity?.recovered, 1);
  assert.equal(result.activity?.emptyFeed, YOUTUBE_CHANNELS.length - 1);
  assert.equal(result.successfulChannels?.some(r => r.channelId === invalid.channelId), false);
});

test("모든 채널에서 긴 HTTP 날짜 대기를 요구해도 실패·보류 총계만 남긴다", async t => {
  const later = new Date(Date.now() + 60_000).toUTCString();
  t.mock.method(global, "fetch", async () => new Response(null, {
    status: 503, headers: { "Retry-After": later },
  }));
  await assert.rejects(collectYoutubeItems(), e => {
    assert.ok(e instanceof AllPartsFailed);
    assert.equal(e.activity?.attempts, YOUTUBE_CHANNELS.length);
    assert.equal(e.activity?.retryDeferred, YOUTUBE_CHANNELS.length);
    assert.equal(e.activity?.retried, 0);
    assert.doesNotMatch(JSON.stringify(e.activity), /UCXZ|http:|OpenAI/);
    return true;
  });
});

test("전체 수집 기한이 지나면 진행 중 요청은 취소하고 대기 채널은 시작하지 않는다", async t => {
  const deadline = new AbortController();
  const normal = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 15_000 ? deadline.signal : normal(ms));
  let starts = 0;
  t.mock.method(global, "fetch", async (_input: unknown, init: RequestInit) => {
    starts++;
    await new Promise<void>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
      if (starts === 4) deadline.abort(new DOMException("Timeout", "TimeoutError"));
    });
  });
  await assert.rejects(collectYoutubeItems(), e => {
    assert.ok(e instanceof AllPartsFailed);
    assert.equal(starts, 4);
    assert.equal(e.activity?.attempts, 4);
    assert.equal(e.activity?.timedOut, YOUTUBE_CHANNELS.length);
    assert.equal(e.activity?.neverStarted, YOUTUBE_CHANNELS.length - 4);
    return true;
  });
});

test("여러 채널의 503 재시도가 미조회 채널의 첫 요청을 앞지르지 않는다", async t => {
  const busy = new Set(YOUTUBE_CHANNELS.slice(0, 4).map(c => c.channelId));
  const calls: string[] = [];
  let active = 0, peak = 0;
  t.mock.method(global, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const id = channelId(input);
    const retry = calls.includes(id);
    calls.push(id);
    peak = Math.max(++active, peak);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (!retry && busy.has(id)) return new Response(null, {status: 503});
    return feed(id, video(id, id.slice(-11)));
  });
  const report = await collectYoutubeItems();
  assert.equal(new Set(calls.slice(0, YOUTUBE_CHANNELS.length)).size, YOUTUBE_CHANNELS.length);
  assert.equal(calls.length, YOUTUBE_CHANNELS.length + busy.size);
  assert.equal(report.activity?.recovered, busy.size);
  assert.equal(report.successfulChannels?.length, YOUTUBE_CHANNELS.length);
  assert.ok(peak <= 4);
});

test("전체 기한이 끝나면 대기 중이던 재시도는 전송하지 않고 다른 채널의 성공은 보존한다", async t => {
  const deadline = new AbortController();
  const normal = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 15_000 ? deadline.signal : normal(ms));
  const busy = new Set(YOUTUBE_CHANNELS.slice(0, 4).map(c => c.channelId));
  const called = new Set<string>();
  t.mock.method(global, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const id = channelId(input);
    assert.ok(!called.has(id));
    called.add(id);
    if (called.size === YOUTUBE_CHANNELS.length) deadline.abort(new DOMException("Timeout", "TimeoutError"));
    return busy.has(id) ? new Response(null, { status: 503 }) : feed(id);
  });
  const result = await collectYoutubeItems();
  assert.equal(called.size, YOUTUBE_CHANNELS.length);
  assert.equal(result.activity?.attempts, YOUTUBE_CHANNELS.length);
  assert.equal(result.activity?.retried, 0);
  assert.equal(result.activity?.retryDeferred, busy.size);
  assert.equal(result.activity?.neverStarted, 0);
  assert.equal(result.successfulChannels?.length, YOUTUBE_CHANNELS.length - busy.size);
  assert.ok(result.successfulChannels?.every(row => !busy.has(row.channelId)));
});
