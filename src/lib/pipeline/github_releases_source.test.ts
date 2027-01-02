import assert from "node:assert/strict";
import test from "node:test";
import { collectGithubReleaseItems, isTrackedRelease } from "./github_releases_source";

test("첫 페이지 포화와 수집창 안의 포화를 구별하며 페이지를 추가 요청하지 않는다", async t => {
  const original = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-fixture";
  t.after(() => {
    if (original === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = original;
  });
  const visited = new Set<string>();
  t.mock.method(global, "fetch", async (request: string) => {
    const url = new URL(request);
    assert.equal(url.search, "?per_page=5");
    assert.ok(!visited.has(url.pathname));
    visited.add(url.pathname);
    const size = visited.size;
    const date = new Date(Date.now() - 1000);
    return Response.json(Array.from({ length: size <= 3 ? 5 : 0 }, (_, i) => ({
      tag_name: "v" + i, html_url: "https://github.com" + url.pathname.slice("/repos".length) + "/tag/v" + i,
      prerelease: true, published_at: i === 1 && size === 2 ? "2020-01-01T00:00:00Z"
        : i === 0 && size === 3 ? null : date.toISOString(),
    })));
  });
  const report = await collectGithubReleaseItems();
  assert.equal(report.problems.length, 0);
  assert.equal(visited.size, 19);
  assert.ok(visited.has("/repos/OpenHands/OpenHands/releases"));
  assert.ok(!visited.has("/repos/All-Hands-AI/OpenHands/releases"));
  assert.ok(visited.has("/repos/google-gemini/deprecated-generative-ai-python/releases"));
  assert.ok(!visited.has("/repos/google/generative-ai-python/releases"));
  assert.equal(visited.size, report.partCount);
  assert.equal(report.activity?.attempts, report.partCount);
  assert.equal(report.activity?.fullPages, 3);
  assert.equal(report.activity?.possibleTruncation, 1);
  assert.equal(report.items.length, 13);
  assert.ok(report.items.every(item => isTrackedRelease(new URL(item.link))));
});

test("이전된 OpenHands의 현재 공식 태그만 직접 릴리스로 판단한다", () => {
  const path = "OpenHands/OpenHands/releases/tag/v1.60.1";
  assert.equal(isTrackedRelease(new URL("https://github.com/" + path)), true);
  assert.equal(isTrackedRelease(new URL("https://github.com/" + path.toLowerCase())), true);
  for (const url of [
    "https://github.com/All-Hands-AI/OpenHands/releases/tag/v1.60.1",
    "https://github.com/OpenHands/OpenHands/releases/tag/",
    "https://github.com/OpenHands/OpenHands/discussions/123",
    "https://github.com/another/OpenHands/releases/tag/v1.60.1",
    "https://example.org/" + path,
    "http://github.com/" + path,
  ]) assert.equal(isTrackedRelease(new URL(url)), false, url);
});
