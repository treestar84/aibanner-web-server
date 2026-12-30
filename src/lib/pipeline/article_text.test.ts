import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { extractArticleText, fetchArticleText } from "./article_text";
import { extractOgImage } from "./og-parser";

const PARAGRAPH = "This paragraph carries the actual story and is long enough to keep. ".repeat(3).trim();
const page = (body: string) => `<html><body><nav><li>A long navigation entry that is not part of the story</li></nav>${body}</body></html>`;

test("본문 문단만 뽑고 메뉴와 짧은 조각은 버린다", () => {
  const text = extractArticleText(page(`<article><h1>Widget 3 is out</h1><p>${PARAGRAPH}</p><p>Share</p><p>${PARAGRAPH} Again.</p></article>`));
  assert.ok(text?.startsWith("Widget 3 is out"));
  assert.ok(!text?.includes("navigation"));
  assert.ok(!text?.includes("Share"));
});

test("목록 안에 겹친 문단을 두 번 읽지 않는다", () => {
  const text = extractArticleText(page(`<article><ul><li><p>${PARAGRAPH} One.</p></li></ul><p>${PARAGRAPH} Two.</p></article>`));
  assert.equal(text?.split("One.").length, 2);
});

test("닫는 태그나 body가 없는 페이지도 읽는다", () => {
  const text = extractArticleText(`<title>Widget</title><h1>Widget 3 is out</h1><p>${PARAGRAPH} One.<p>${PARAGRAPH} Two.`);
  assert.deepEqual(text?.split("\n"), ["Widget 3 is out", `${PARAGRAPH} One.`, `${PARAGRAPH} Two.`]);
});

test("태그가 지나치게 깊게 겹친 페이지는 바로 포기한다", async () => {
  const startedAt = Date.now();
  const bytes = Buffer.from(page("<div>".repeat(300_000) + `<p>${PARAGRAPH} ${PARAGRAPH}</p>`));
  const fetchBytes = async () => ({ bytes, url: "https://example.com/a" }) as never;
  assert.equal(await fetchArticleText("https://example.com/a", 1_000, fetchBytes), null);
  const fallback = await extractOgImage("https://example.com/a", fetchBytes);
  assert.equal(fallback, "/images/default-thumbnail.png");
  // Archived API responses and current SSR cards both depend on this public path.
  const png = readFileSync(new URL("../../../public" + fallback, import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(png.readUInt32BE(16) >= 64 && png.readUInt32BE(20) >= 48);
  assert.ok(Date.now() - startedAt < 3_000);
});

test("본문 태그가 수백 번 겹쳐도 같은 글을 한 번만 읽는다", () => {
  const startedAt = Date.now();
  const text = extractArticleText("<article>".repeat(500) + `<p>${PARAGRAPH} One.</p><p>${PARAGRAPH} Two.</p>` + "<p>x</p>".repeat(50_000));
  assert.equal(text, `${PARAGRAPH} One.\n${PARAGRAPH} Two.`);
  assert.ok(Date.now() - startedAt < 3_000);
});

test("본문이 너무 짧은 페이지는 읽지 못한 것으로 본다", () => {
  assert.equal(extractArticleText(page("<article><p>Please enable JavaScript to continue reading.</p></article>")), null);
});

test("큰 페이지도 오래 붙잡지 않는다", () => {
  const items = Array.from({ length: 5_000 }, (_, index) => `<ul><li><p>nested paragraph number ${index} in a list</p></li></ul>`);
  const startedAt = Date.now();
  assert.ok(extractArticleText(page(`<article>${items.join("")}</article>`)));
  assert.ok(Date.now() - startedAt < 3_000);
});

test("주소를 읽지 못하면 null을 돌려준다", async () => {
  assert.equal(await fetchArticleText("https://example.com/a", 1_000, async () => { throw new Error("HTTP 403"); }), null);
});
