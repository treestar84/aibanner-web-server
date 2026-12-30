import assert from "node:assert/strict";
import test from "node:test";

import type { RssItem } from "./rss";
import { collectRssItems } from "./rss";
import { collectRedditItems } from "./reddit_source";
import { canAdvanceWindow, collectParts, sourceFailureCounts, sourceOutcome, SourceDisabledError, statusOf } from "./source_report";

const item = (link: string) => ({ link, title: link }) as RssItem;
const ok = (name: string, ...links: string[]) => ({ name, collect: async () => links.map(item) });
const broken = (name: string) => ({ name, collect: async () => { throw new Error("HTTP 429"); } });

test("새 글 없음과 실패를 다르게 적는다", async () => {
  assert.equal(statusOf(await collectParts([ok("a", "1"), ok("b")])), "ok");
  assert.equal(statusOf(await collectParts([ok("a"), ok("b")])), "empty");
  const partial = await collectParts([ok("a", "1"), broken("b")]);
  assert.equal(statusOf(partial), "partial");
  assert.deepEqual(partial.problems, [{ part: "b", reason: "HTTP 429" }]);
});

test("전부 실패하면 빈 목록이 아니라 오류로 끝난다", async () => {
  await assert.rejects(collectParts([broken("a"), broken("b")]), /all 2 parts failed.*HTTP 429/);
});

test("겹친 글은 앞에 적은 소스의 것만 남긴다", async () => {
  const first = { link: "1", title: "first" } as RssItem;
  const report = await collectParts([{ name: "a", collect: async () => [first] }, ok("b", "1", "2")]);
  assert.deepEqual(report.items.map(({ title }) => title), ["first", "2"]);
});

test("절반 이상 실패하면 다음 회차의 수집 시작점을 옮기지 않는다", async () => {
  assert.equal(canAdvanceWindow(await collectParts([ok("a"), ok("b"), broken("c")])), true);
  assert.equal(canAdvanceWindow(await collectParts([ok("a"), broken("b")])), false);
  assert.equal(canAdvanceWindow({ items: [], partCount: 0, problems: [] }), true);
});

test("주소가 막힌 피드는 이름과 까닭이 남는다", async () => {
  await assert.rejects(
    collectRssItems(24, [{ url: "http://127.0.0.1/feed", title: "막힌 피드", tier: "P2_RAW" }]),
    /막힌 피드/
  );
});

test("승인받은 키가 없으면 Reddit에 요청하지 않는다", async () => {
  const saved = { id: process.env.REDDIT_CLIENT_ID, secret: process.env.REDDIT_CLIENT_SECRET };
  const originalFetch = global.fetch;
  delete process.env.REDDIT_CLIENT_ID;
  delete process.env.REDDIT_CLIENT_SECRET;
  global.fetch = (async () => { throw new Error("must not fetch"); }) as typeof fetch;
  try {
    await assert.rejects(collectRedditItems(24), SourceDisabledError);
  } finally {
    global.fetch = originalFetch;
    if (saved.id !== undefined) process.env.REDDIT_CLIENT_ID = saved.id;
    if (saved.secret !== undefined) process.env.REDDIT_CLIENT_SECRET = saved.secret;
  }
});

test("동기 예외도 해당 피드만 실패하고 URL·인증값은 진단에서 제외한다", async () => {
  const throws = { name: "feed", collect: () => { throw new Error("HTTP 401 https://example.org?token=mytoken Bearer mysecret api_key=hidden"); } };
  for (const options of [{}, { gapMs: 0 }]) {
    const report = await collectParts([throws, ok("working", "item")], options);
    assert.equal(report.items.length, 1);
    assert.equal(statusOf(report), "partial");
    assert.match(report.problems[0].reason, /HTTP 401/);
    assert.doesNotMatch(report.problems[0].reason, /mytoken|mysecret|hidden/);
  }
});

test("수집기 종류와 관계없이 날짜·제목·주소가 유효한 항목만 순위와 체크포인트에 반영한다", async () => {
  const { validateCollectedItems } = await import("./source_report");
  const now = new Date("2026-12-27T01:00:00Z");
  const valid = { ...item("https://example.com/news"), publishedAt: now };
  const invalid = [
    { ...valid, publishedAt: new Date(NaN) },
    { ...valid, publishedAt: new Date(now.getTime() + 1) },
    { ...valid, title: " " }, { ...valid, link: "file:///image" },
  ];
  const report = { items: invalid, partCount: 1, problems: [] };
  assert.throws(() => validateCollectedItems(report, now), /no valid articles/);
  const partial = validateCollectedItems({ ...report, items: [valid, ...invalid] }, now);
  assert.deepEqual(partial.items, [valid]);
  assert.equal(statusOf(partial), "partial");
  assert.equal(canAdvanceWindow(partial), false);
  assert.equal(statusOf(validateCollectedItems({ ...report, items: [] })), "empty");
});

test("피드의 동시 요청을 제한해도 순서·부분 실패·중복 제거를 유지한다", async () => {
  let active = 0;
  let peak = 0;
  const parts = Array.from({ length: 7 }, (_, index) => ({
    name: String(index),
    collect: async () => {
      peak = Math.max(++active, peak);
      await new Promise((resolve) => setTimeout(resolve, index === 0 ? 20 : 1));
      active--;
      if (index === 2) throw new Error("timeout");
      return [item(String(index)), { ...item("shared"), title: String(index) }];
    },
  }));
  const result = await collectParts(parts, { concurrency: 3 });
  assert.equal(peak, 3);
  assert.deepEqual(result.items.map((row) => row.title), ["0", "0", "1", "3", "4", "5", "6"]);
  assert.deepEqual(result.problems, [{ part: "2", reason: "timeout" }]);
  await assert.rejects(collectParts(parts, { concurrency: 0 }), /positive concurrency/);
});

test("수집 진단은 정상 무소식, 정책 제외, 빈 문서, 장애를 구분하고 실패 시각은 기록하지 않는다", async () => {
  assert.equal(sourceOutcome({ raw: 0 }, 0, false), "empty_feed");
  assert.equal(sourceOutcome({ raw: 12, dated: 0 }, 0, false), "no_recent");
  assert.equal(sourceOutcome({ raw: 12, dated: 3 }, 0, false), "filtered");
  assert.equal(sourceOutcome({ emptyDocument: true }, 0, true), "empty_document");
  assert.equal(sourceOutcome({ http: 503 }, 0, true), "failed");
  const report = await collectParts([
    { name: "ok", healthKey: "stable", collect: async sample => {
      Object.assign(sample, { raw: 3, dated: 1, http: 200 });
      return [{ ...item("https://example.org/1"), publishedAt: new Date("2026-12-25T02:00:00Z") }];
    } },
    { ...broken("down"), healthKey: "unavailable" },
    { ...ok("old"), healthKey: "quiet" },
  ]);
  assert.deepEqual(report.successfulChannels?.map(c => c.channelId).sort(), ["quiet", "stable"]);
  assert.equal(report.successfulChannels?.find(c => c.channelId === "quiet")?.count, 0);
  assert.equal(report.successfulChannels?.find(c => c.channelId === "stable")?.latest, "2026-12-25T02:00:00.000Z");
});

test("retained diagnostics contain only bounded failure counts", () => {
  assert.deepEqual(sourceFailureCounts([
    "KORAIA page HTTP 403", "KORAIA API timeout", "HTTP 503", "HTTP 503",
    "secret URL https://example.org/x", "channel ID mismatch",
  ]), { page_http_403: 1, api_timeout: 1, http_503: 2, other: 1, invalid_response: 1 });
  assert.equal(sourceFailureCounts([]), undefined);
});
