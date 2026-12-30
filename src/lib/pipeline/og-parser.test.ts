import assert from "node:assert/strict";
import test from "node:test";
import { batchExtractArticleMetadata, extractArticleMetadata } from "./og-parser";

const url = "https://example.org/article";
const at = "2021-12-21T01:20:09.000Z";
const meta = (value: string) => '<meta property="article:published_time" content="' + value + '">';
const document = (head: string, final = url) => async () => ({
  url: final, bytes: Buffer.from("<html><head>" + head + "</head><body></body></html>"),
  contentType: "text/html",
});

test("이미지와 원문 발행 시각을 같은 요청에서 추출하고 URL별 중복을 제거한다", async () => {
  let requests = 0;
  const data = await batchExtractArticleMetadata([url, url, url + "/unavailable"], 2, async (page) => {
    requests++;
    if (page !== url) throw new Error("unavailable");
    return document('<meta property="og:image" content="/a.png">' + meta("2021-12-21T01:20:09+0000") +
      '<meta property="article:modified_time" content="2021-12-21T12:26:24+0000">')();
  });
  assert.equal(requests, 2);
  assert.deepEqual(data.get(url), { imageUrl: "https://example.org/a.png", publishedAt: at });
  assert.equal(data.get(url + "/unavailable")?.publishedAt, null);
  await assert.rejects(batchExtractArticleMetadata([url], 0), RangeError);
});

test("정확한 발행일만 사용한다. 서로 다른 시간대의 같은 시각은 허용한다", async () => {
  for (const head of [
    meta("2021-12-21") + '<meta name="published_time" content="2021-12-21T10:20:09+09:00">',
    meta(at) + '<meta itemprop="datePublished" content="2021-12-20T17:20:09-08:00">',
  ]) {
    const result = await extractArticleMetadata(url, document(head, "https://www.example.org/article/"));
    assert.equal(result.publishedAt, at);
  }
  for (const head of [
    meta("2099-12-21T01:20:09Z"), meta("2021-02-30T01:20:09Z"), meta("2021-12-21"),
    meta("2021-12-21T01:20:09"), meta("2021-12-21T01:20:09+24:00"), meta("garbage"),
    meta(at) + meta("2021-12-22T01:20:09Z"),
    '<meta name="date" content="' + at + '">',
    '<meta property="article:modified_time" content="' + at + '">',
    '</head><body><article>' + meta(at) + '</article>',
  ]) {
    assert.equal((await extractArticleMetadata(url, document(head))).publishedAt, null, head);
  }
  for (const final of ["https://example.org/login", "https://other.org/article", url + "?id=2"]) {
    assert.equal((await extractArticleMetadata(url, document(meta(at), final))).publishedAt, null);
  }
});

test("이미 읽은 문서와 일치하는 JSON-LD 기사에 한해 발행시각을 보완한다", async () => {
  const json = (node: object) => '<script type="application/ld+json">' +
    JSON.stringify({ "@context": "https://schema.org", ...node }) + "</script>";
  const article = { "@type": "NewsArticle", url, datePublished: at };
  for (const head of [
    json(article),
    json({ "@graph": [{ ...article, url: "https://example.org/unrelated", datePublished: "2020-01-01T01:00:00Z" },
      { "@type": ["Article", "BlogPosting"], mainEntityOfPage: { "@id": url }, datePublished: at }] }),
    meta(at) + json({ ...article, datePublished: "2021-12-21T10:20:09+09:00" }),
    json({ "@type": "TechArticle", "@id": url + "#article", datePublished: at }),
  ]) {
    assert.equal((await extractArticleMetadata(url, document(head))).publishedAt, at);
  }
  for (const head of [
    json({ ...article, url: "https://example.org/unrelated" }),
    json({ ...article, mainEntityOfPage: url + "?id=1" }),
    json({ ...article, url: undefined }),
    json({ ...article, "@type": "WebPage" }),
    json({ ...article, "@context": "https://other.org" }),
    json({ ...article, datePublished: "2021-12-21" }),
    json({ ...article, datePublished: undefined, dateModified: at }),
    json({ ...article, datePublished: "2099-01-01T00:00:00Z" }),
    json({ ...article, datePublished: "2021-12-22T01:20:09Z" }) + meta(at),
    json({ "@type": "ItemList", itemListElement: [article] }),
    '</head><body>' + json(article), '<script type="application/ld+json">{</script>',
    json({ ...article, text: "a".repeat(131072) }),
  ]) {
    assert.equal((await extractArticleMetadata(url, document(head))).publishedAt, null);
  }
  assert.equal((await extractArticleMetadata(url, document(json(article), url + "/login"))).publishedAt, null);
});
