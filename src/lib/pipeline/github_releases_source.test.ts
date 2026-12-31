import assert from "node:assert/strict";
import test from "node:test";
import { collectGithubReleaseItems } from "./github_releases_source";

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
      tag_name: "v" + i, html_url: "https://github.com" + url.pathname + "/tag/v" + i,
      prerelease: true, published_at: i === 1 && size === 2 ? "2020-01-01T00:00:00Z"
        : i === 0 && size === 3 ? null : date.toISOString(),
    })));
  });
  const report = await collectGithubReleaseItems();
  assert.equal(report.problems.length, 0);
  assert.equal(visited.size, report.partCount);
  assert.equal(report.activity?.attempts, report.partCount);
  assert.equal(report.activity?.fullPages, 3);
  assert.equal(report.activity?.possibleTruncation, 1);
  assert.equal(report.items.length, 13);
});
