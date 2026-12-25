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
