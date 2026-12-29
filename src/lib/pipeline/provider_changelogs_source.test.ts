import assert from "node:assert/strict";
import test from "node:test";

import {
  collectProviderChangelogItems,
  parseChangelogMarkdown,
  PROVIDER_CHANGELOGS,
} from "./provider_changelogs_source";

const NOW = new Date("2026-12-25T00:00:00Z");
const [CLAUDE, GEMINI] = PROVIDER_CHANGELOGS;

const CLAUDE_PAGE = `
### December 22, 2026

* The TLS certificates for the Claude API are changing. A new format was released.
* We’ve launched **[Claude Opus 5.6](https://example.com/opus)** (\`claude-opus-5-6\`), built for long-running work. It costs $4.
* Reports can now have empty values.

### December 1, 2026

* We’ve launched an older thing.
`;
const GEMINI_PAGE = `
## December 18, 2026 {#12-18-2026}

*   **Gemini Helium (\`gemini-helium\`) generally available (GA)**: Released
    [Gemini Helium](/docs/models) on both tiers.

    It has a 1M-token window.
*   **Old model**: Deprecated and shut down.
`;

test("새로 나온 것만 제목과 설명으로 옮긴다", () => {
  const items = parseChangelogMarkdown(CLAUDE_PAGE, CLAUDE, NOW);
  assert.deepEqual(items.map(({ title }) => title), [
    "Claude API: We’ve launched Claude Opus 5.6, built for long-running work",
    "Claude API: We’ve launched an older thing",
  ]);
  assert.ok(items[0].summary.includes("It costs $4."));
  assert.equal(items[0].sourceDomain, "platform.claude.com");
});

test("굵은 제목과 여러 줄 설명을 읽는다", () => {
  const [item, ...rest] = parseChangelogMarkdown(GEMINI_PAGE, GEMINI, NOW);
  assert.equal(rest.length, 0);
  assert.equal(item.title, "Gemini API: Gemini Helium generally available (GA)");
  assert.ok(item.summary.includes("1M-token window"));
});

test("같은 문서의 소식마다 주소가 달라 하나로 합쳐지지 않는다", () => {
  const links = parseChangelogMarkdown(CLAUDE_PAGE, CLAUDE, NOW).map(({ link }) => link);
  assert.equal(new Set(links).size, links.length);
  assert.ok(links.every((link) => link.startsWith(`${CLAUDE.pageUrl}#:~:text=`)));
});

test("날짜만 있는 글을 앞날의 글로 적지 않는다", () => {
  const morning = new Date("2026-12-22T03:00:00Z");
  assert.deepEqual(parseChangelogMarkdown(CLAUDE_PAGE, CLAUDE, morning)[0].publishedAt, morning);
});

test("문서 모양이 바뀌면 새 글 없음이 아니라 실패로 알린다", async () => {
  const reply = (text: string) => async () => ({ bytes: Buffer.from(text), contentType: "text/markdown", url: "" });
  const report = await collectProviderChangelogItems(24, async (url) =>
    (url === CLAUDE.markdownUrl ? reply("# Moved") : reply(GEMINI_PAGE))(), NOW);
  assert.deepEqual(report.items, []);
  assert.deepEqual(report.problems, [{ part: "Claude API", reason: "no dated entries found" }]);
});

test("내일로 적힌 출시 예고를 현재 시각에 공개된 소식으로 바꾸지 않는다", () => {
  assert.deepEqual(parseChangelogMarkdown("### December 26, 2026\n\n* Released the new model.", CLAUDE, NOW), []);
});
