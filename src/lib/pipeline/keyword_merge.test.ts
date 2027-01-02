import assert from "node:assert/strict";
import test from "node:test";

import {
  canAbsorbByMeaning,
  deduplicateKeywords,
  matchKeywordsToItems,
  normalizeKeywords,
  shouldMergeKeywordEntries,
  type KeywordCandidate,
} from "./keywords";
import type { RssItem } from "./rss";

const item = (title: string, summary = ""): RssItem => ({
  title,
  summary,
  link: `https://example.com/${encodeURIComponent(title)}`,
  publishedAt: new Date("2026-12-24T00:00:00Z"),
  sourceDomain: "example.com",
  feedTitle: "Example",
  tier: "P1_CONTEXT",
  lang: "en",
});

const candidate = (text: string, matched: number[]): KeywordCandidate => ({
  text,
  count: matched.length,
  domains: new Set(["example.com"]),
  matchedItems: new Set(matched),
  latestAt: new Date("2026-12-24T00:00:00Z"),
  tier: "P1_CONTEXT",
  domainBonus: 0,
  authorityOverride: 0,
});

const merges = (left: string, leftItems: number[], right: string, rightItems: number[]) =>
  shouldMergeKeywordEntries(
    { keyword: { keyword: left }, candidate: candidate(left, leftItems) },
    { keyword: { keyword: right }, candidate: candidate(right, rightItems) }
  );

test("한 회차 안에서 표기만 다른 이름을 하나로 줄이고 근거 기사를 합친다", () => {
  const result = deduplicateKeywords([
    { keyword: "Claude Code Skills", aliases: [], sourceItems: [1] },
    { keyword: "클로드 코드 스킬 공개", aliases: ["스킬"], sourceItems: [2] },
    { keyword: "Claude Opus 5.6", aliases: [], sourceItems: [3] },
    { keyword: "Claude Opus 5.5", aliases: [], sourceItems: [4] },
  ]);
  assert.deepEqual(result.map((keyword) => keyword.keyword), ["Claude Code Skills", "Claude Opus 5.6", "Claude Opus 5.5"]);
  assert.deepEqual([...result[0].sourceItems!].sort(), [1, 2]);
  assert.ok(result[0].aliases.includes("클로드 코드 스킬 공개"));
});

test("같은 기사를 다뤄도 버전이나 등급이 다르면 합치지 않는다", () => {
  assert.equal(merges("Claude Opus 5.6", [1, 2, 3], "Claude Sonnet 5.6", [1, 2, 3]), false);
  assert.equal(merges("Codex CLI 0.163.0", [1, 2], "Codex CLI 0.157.0", [1, 2]), false);
});

test("더 자세한 이름은 거의 같은 기사를 다룰 때만 합친다", () => {
  assert.equal(merges("Gemini 4", [1, 2, 3], "Gemini 4 Flash", [1, 2, 3]), true);
  assert.equal(merges("Gemini 4", [1, 2, 3, 4], "Gemini 4 Flash", [1]), false);
});

test("뉴스레터 한 건에 같이 나왔다고 남남인 소식을 합치지 않는다", () => {
  assert.equal(merges("Cursor", [7], "Windsurf", [7]), false);
  assert.equal(merges("Cursor", [7, 8], "Windsurf", [7, 8]), true);
});

test("AI가 같은 뜻이라고 해도 이름이 다르다고 말하면 합치지 않는다", () => {
  const candidates = new Map([
    ["claude opus 5.6", candidate("Claude Opus 5.6", [1, 2])],
    ["claude opus 5.5", candidate("Claude Opus 5.5", [1, 2])],
    ["cursor", candidate("Cursor", [1, 2])],
    ["anysphere", candidate("Anysphere", [1, 2, 3])],
    ["windsurf", candidate("Windsurf", [9])],
  ]);
  assert.equal(canAbsorbByMeaning("claude opus 5.6", "claude opus 5.5", candidates), false);
  assert.equal(canAbsorbByMeaning("cursor", "anysphere", candidates), true);
  assert.equal(canAbsorbByMeaning("cursor", "windsurf", candidates), false);
});

test("이름이 나오지 않는 기사는 AI가 근거라고 적어도 붙이지 않는다", () => {
  const items = [
    item("Google brings Gemini Live to desktop"),
    item("Gemini CLI adds a plan mode", "We streamed a live coding session."),
    item("Google I/O recap", "Google also showed Gemini Live on stage."),
    item("Rust 1.99 released"),
  ];
  const matched = (sourceItems: number[]) => [
    ...matchKeywordsToItems([{ keyword: "Gemini Live", aliases: [], sourceItems }], items).get("gemini live")!.matchedItems,
  ];
  assert.deepEqual(matched([]), [0]);
  assert.deepEqual(matched([2]), [0, 2]);
  assert.deepEqual(matched([3]), [0]);
});

test("잘못된 AI 출력 한 행이 정상 제품명과 뒤쪽 기사 근거를 버리게 하지 않는다", async t => {
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "offline-fixture";
  t.after(() => {
    if (prior === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prior;
  });
  const rows = [
    { keyword: 17, aliases: [] }, null, "other", { keyword: ["ignored"], aliases: [] },
    { keyword: "   ", aliases: [] }, { keyword: "Invalid\u0000value", aliases: [] },
    { keyword: "Msty Studio Desktop", aliases: [false, "Msty\u0000", "  "], sources: [0, 1, 1, "2"] },
  ];
  const mocked = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify(rows) } }] }));
  const words = await normalizeKeywords([item("Msty Studio Desktop adds MCP tools for developers")]);
  assert.equal(mocked.mock.callCount(), 1);
  assert.deepEqual(words.map(row => row.keyword), ["Msty Studio Desktop"]);
  assert.deepEqual([...words[0].candidates.matchedItems], [0]);
  assert.deepEqual(words[0].aliases, []);
});
