import assert from "node:assert/strict";
import test from "node:test";
import { articleImage, isArticleLink, webArticleImage } from "./article-link";

test("article links reject ambiguous authorities but keep handles in paths", () => {
  for (const url of [
    null, undefined, 4, "", "file:///a", "javascript:void(0)", "//example.org",
    "https://@example.org/", "https://reader@example.org/news",
    "https://reader:password@example.org/news", "https://one.example%40two.example",
    "https://one.example\\@two.example/", "https://one.example\n.two.example/",
    "https://example.org:99999/", "http://example.org:0/", "https:///example.org",
  ]) assert.equal(isArticleLink(url), false, String(url));
  for (const url of [
    "https://example.org/@editor?q=a@b#section", "https://뉴스.example/소식",
    "https://example.org/news%20today", "http://example.org/@profile",
  ]) assert.equal(isArticleLink(url), true, url);
});

test("placeholder images remain local and do not load a malformed remote URI", () => {
  assert.equal(articleImage("/images/icon.png"), "/images/icon.png");
  assert.equal(articleImage("https://example.org/1.png"), "https://example.org/1.png");
  for (const value of [null, "", "//example.org/1.png", "/\\host/1.png", "https://user@example.org/a"]) {
    assert.equal(articleImage(value), "/images/default-thumbnail.png");
  }
});

test("web thumbnails use secure media and keep original HTTP articles reachable", () => {
  assert.equal(webArticleImage(" http://example.org/image.jpg "), "/images/default-thumbnail.png");
  assert.equal(webArticleImage("HTTPS://example.org/image.jpg"), "HTTPS://example.org/image.jpg");
  assert.equal(webArticleImage("//unknown.example/image.jpg"), "/images/default-thumbnail.png");
  assert.equal(webArticleImage("/images/stock.png"), "/images/stock.png");
  assert.equal(isArticleLink("http://example.org/original"), true);
});
