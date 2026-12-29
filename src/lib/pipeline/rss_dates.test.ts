import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseRssPublishedAt, RSS_FEEDS } from "./rss";

const kstSource = { assumedTimezoneOffset: "+09:00" };

test("timezone-free AI타임스 timestamps are interpreted as KST", () => {
  assert.equal(
    parseRssPublishedAt("2026-10-25 17:37:08", kstSource)?.toISOString(),
    "2026-10-25T08:37:08.000Z"
  );
  assert.equal(
    parseRssPublishedAt("2026-10-25T17:37:08.125", kstSource)?.toISOString(),
    "2026-10-25T08:37:08.125Z"
  );
});

test("explicit offsets and RFC dates keep their own timezone", () => {
  for (const value of [
    "2026-10-25T08:37:08Z",
    "2026-10-25T10:37:08+02:00",
    "Sun, 25 Oct 2026 08:37:08 GMT",
  ]) {
    assert.equal(
      parseRssPublishedAt(value, kstSource)?.toISOString(),
      "2026-10-25T08:37:08.000Z"
    );
  }
});

test("unconfigured sources preserve their existing timestamp semantics", () => {
  const value = "2026-10-25 17:37:08";
  assert.equal(parseRssPublishedAt(value, {})?.getTime(), new Date(value).getTime());
  // A day-only value carries no clock time: do not invent a KST midnight.
  assert.equal(
    parseRssPublishedAt("2026-10-25", kstSource)?.toISOString(),
    new Date("2026-10-25").toISOString()
  );
});

test("missing and malformed dates remain ineligible rather than becoming now", () => {
  for (const value of [undefined, "", " ", "not-a-date", "2026-99-25 17:37:08"]) {
    assert.equal(parseRssPublishedAt(value, kstSource), null);
  }
});

test("restored AI타임스 uses the source-specific offset", () => {
  const feed = RSS_FEEDS.find((entry) => entry.url === "https://www.aitimes.com/rss/allArticle.xml");
  assert.ok(feed);
  assert.equal(feed.assumedTimezoneOffset, "+09:00");
});

test("AI타임스 timestamps do not shift between UTC and Seoul hosts", () => {
  const modulePath = fileURLToPath(new URL("./rss.ts", import.meta.url));
  const program = `const {parseRssPublishedAt}=require(${JSON.stringify(modulePath)}); console.log(parseRssPublishedAt("2026-10-25 17:37:08", {assumedTimezoneOffset:"+09:00"}).toISOString());`;
  const values = ["UTC", "Asia/Seoul"].map((timezone) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--eval", program], {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, TZ: timezone },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  });
  assert.deepEqual(values, ["2026-10-25T08:37:08.000Z", "2026-10-25T08:37:08.000Z"]);
});

test("미래·없는 날짜와 제목 또는 공개 주소가 없는 글을 제외하고 명시한 영구 링크만 살린다", async () => {
  const { parseRssFeed } = await import("./rss");
  const config = RSS_FEEDS.find((f) => f.title === "TLDR AI")!;
  const item = (link: string, date = "2026-12-26T10:00:00Z", title = "기사") =>
    `<item><title>${title}</title>${link}<pubDate>${date}</pubDate></item>`;
  const xml = '<rss version="2.0"><channel><title>Feed</title>' + [
    item('<guid isPermaLink="true">https://example.org/origin</guid>'),
    item('<guid isPermaLink="false">https://example.org/id</guid>'),
    item('<guid isPermaLink="true">http://127.0.0.1/not-public</guid>'),
    item('<link>https://example.org/first</link><guid isPermaLink="true">https://example.org/id</guid>'),
    item('<link>https://example.org/future</link>', "2026-12-26T11:00:01Z"),
    item('<link>https://example.org/invalid</link>', "2026-02-30T10:00:00Z"),
    item('<link>https://example.org/empty</link>', undefined, " "),
    item('<link>javascript:bad</link>'),
    item('<link>https://example.org/missing</link>', ""),
  ].join("") + "</channel></rss>";
  const parsed = await parseRssFeed(xml, config, new Date("2026-12-26T11:00:00Z"));
  assert.deepEqual(parsed.items.map((i) => i.link), ["https://example.org/origin", "https://example.org/first"]);
  assert.equal(parsed.totalItems, 9);
  assert.equal(parsed.permalinkItems, 1);
  assert.equal(parsed.futureItems, 1);
  assert.equal(parsed.invalidDateItems, 1);
  assert.equal(parsed.missingDateItems, 1);
  assert.equal(parsed.invalidContentItems, 4);
});

test("RSS 점검과 수집은 같은 크기 제한과 연결 초기화 재시도를 사용한다", async () => {
  const { downloadRssFeed } = await import("./rss");
  for (const code of ["ECONNRESET", "UND_ERR_SOCKET", "ENOTFOUND", "HTTP 403"]) {
    let calls = 0;
    const download = downloadRssFeed("https://example.org/feed", 8000, async (url, options) => {
      calls++;
      assert.ok(options);
      assert.equal(options.maxBytes, 5 * 1024 * 1024);
      assert.ok(options.timeoutMs! <= 8000);
      if (calls === 1) throw new Error("fetch failed", { cause: { code } });
      return { url, bytes: Buffer.from("ok"), contentType: "text/xml" };
    });
    if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") {
      assert.equal((await download).retried, true);
      assert.equal(calls, 2);
    } else {
      await assert.rejects(download, /fetch failed/);
      assert.equal(calls, 1);
    }
  }
});
