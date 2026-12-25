import assert from "node:assert/strict";
import test from "node:test";

import type { RssItem } from "./rss";
import { collectRssItems } from "./rss";
import { collectRedditItems } from "./reddit_source";
import { canAdvanceWindow, collectParts, SourceDisabledError, statusOf } from "./source_report";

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
