import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeAliasKey,
  compactAliasKey,
  buildAliasLookupKeys,
  buildCanonicalIdIndex,
  resolveCanonicalKeywordIds,
  type KeywordNameRecord,
} from "@/lib/pipeline/keyword_identity";
import { buildKeywordId } from "@/lib/pipeline/keyword_slug";
import type { NormalizedKeyword } from "@/lib/pipeline/keywords";

function makeKeyword(overrides: Partial<NormalizedKeyword>): NormalizedKeyword {
  return {
    keywordId: "kw_default",
    keyword: "Default Keyword",
    aliases: [],
    candidates: {
      text: "Default Keyword",
      count: 1,
      domains: new Set(["example.com"]),
      matchedItems: new Set([0]),
      latestAt: new Date("2026-07-01T00:00:00Z"),
      tier: "P1_CONTEXT",
      domainBonus: 0,
      authorityOverride: 0,
    },
    ...overrides,
  };
}

test("normalizeAliasKey lowercases, NFKC-normalizes, and collapses whitespace", () => {
  assert.equal(normalizeAliasKey("  Gemini   CLI  "), "gemini cli");
  assert.equal(normalizeAliasKey("MCP-Server"), "mcp-server");
});

test("compactAliasKey strips all whitespace after normalizing", () => {
  assert.equal(compactAliasKey("바이브 코딩"), "바이브코딩");
  assert.equal(compactAliasKey("바이브코딩"), "바이브코딩");
});

test("buildAliasLookupKeys returns both spaced and compact forms without duplicates", () => {
  assert.deepEqual(buildAliasLookupKeys("바이브 코딩"), ["바이브 코딩", "바이브코딩"]);
  assert.deepEqual(buildAliasLookupKeys("바이브코딩"), ["바이브코딩"]);
});

test("buildAliasLookupKeys drops keys shorter than 2 chars", () => {
  assert.deepEqual(buildAliasLookupKeys("a"), []);
});

const today = (keyword: string): NormalizedKeyword =>
  makeKeyword({ keywordId: buildKeywordId(keyword), keyword });

const seen = (keyword_id: string, keyword: string, last_seen_at = "2026-12-20T00:00:00Z"): KeywordNameRecord => ({
  keyword_id,
  keyword,
  last_seen_at,
});

function resolveIds(names: readonly string[], history: readonly KeywordNameRecord[]): string[] {
  const { resolved } = resolveCanonicalKeywordIds(names.map(today), buildCanonicalIdIndex(history));
  return resolved.map((keyword) => keyword.keywordId);
}

test("표기만 달라진 소식은 지난 이름표를 이어받는다", () => {
  const id = buildKeywordId("Claude Code Skills");
  for (const name of ["클로드 코드 스킬", "claude-code skills", "Anthropic Claude Code Skills"]) {
    assert.deepEqual(resolveIds([name], [seen(id, "Claude Code Skills")]), [id], name);
  }
});

test("버전, 등급, 제품 단어가 다르면 새 이름표를 쓴다", () => {
  const history = [
    seen(buildKeywordId("Claude Opus 5.5"), "Claude Opus 5.5"),
    seen(buildKeywordId("Gemini Live"), "Gemini Live"),
    seen(buildKeywordId("DeepSeek"), "DeepSeek"),
  ];
  const names = ["Claude Opus 5.6", "Claude Sonnet 5.5", "Gemini Robotics", "DeepSeek Harness"];
  assert.deepEqual(resolveIds(names, history), names.map(buildKeywordId));
});

test("여러 소식이 섞인 옛 이름표는 처음 만든 이름의 소식만 이어받는다", () => {
  const id = buildKeywordId("DeepSeek Harness");
  const history = [
    seen(id, "DeepSeek Harness", "2026-12-01T00:00:00Z"),
    seen(id, "Gemini Live", "2026-12-20T00:00:00Z"),
  ];
  assert.deepEqual(resolveIds(["딥시크 하네스"], history), [id]);
  assert.deepEqual(resolveIds(["Gemini Live"], history), [buildKeywordId("Gemini Live")]);
});

test("처음 이름을 알 수 없는 이름표는 이름이 모두 같은 소식일 때만 믿는다", () => {
  assert.deepEqual(resolveIds(["MCP 서버"], [seen("old_id", "MCP Server"), seen("old_id", "MCP Servers")]), ["old_id"]);
  assert.deepEqual(
    resolveIds(["MCP 서버"], [seen("old_id", "MCP Server"), seen("old_id", "Gemini Live")]),
    [buildKeywordId("MCP 서버")]
  );
});

test("같은 소식의 이름표가 여럿이면 최근에 쓴 것을 고른다", () => {
  assert.deepEqual(
    resolveIds(["바이브 코딩"], [
      seen("older", "바이브코딩", "2026-11-01T00:00:00Z"),
      seen("newer", "vibe coding", "2026-12-20T00:00:00Z"),
    ]),
    ["newer"]
  );
});

test("한 회차에서 이름표 하나를 두 소식에 붙이지 않는다", () => {
  const ids = resolveIds(["MCP 서버", "MCP Server"], [seen("kw_history", "MCP Servers")]);
  assert.equal(new Set(ids).size, 2);
});

test("다른 키워드가 이번 회차에 쓸 이름표를 빼앗지 않는다", () => {
  const own = buildKeywordId("MCP Server");
  const ids = resolveIds(["MCP 서버", "MCP Server"], [seen(own, "MCP Server")]);
  assert.equal(ids[1], own);
  assert.notEqual(ids[0], own);
});

test("이름표 말고 다른 값은 바꾸지 않는다", () => {
  const original = makeKeyword({ keywordId: "kw_x", keyword: "Gemini CLI", aliases: ["제미나이 CLI"] });
  const { resolved, remappedCount } = resolveCanonicalKeywordIds(
    [original],
    buildCanonicalIdIndex([seen("kw_history", "Gemini CLI")])
  );
  assert.equal(remappedCount, 1);
  assert.deepEqual(resolved[0], { ...original, keywordId: "kw_history" });
});

test("이전 원래 이름이 만료된 경우에도 교차 등록된 다른 제품에는 ID를 빌려주지 않는다", () => {
  const prior = seen("cursor_api", "Claude Fable 5.2");
  const registered_names = ["cursor api", "claude fable"];
  assert.deepEqual(resolveIds(["Claude Fable 5.2"], [{ ...prior, registered_names }]), ["claude_fable_5_2"]);
  assert.deepEqual(resolveIds(["Claude Fable 5.2"], [{ ...prior, registered_names: ["cursor api"] }]), ["cursor_api"]);
  assert.deepEqual(resolveIds(["Claude Fable 5.2"], [{ ...prior, registered_names: ["claude fable"] }]), ["cursor_api"]);
  assert.deepEqual(resolveIds(["Cursor API"], [{ ...seen("cursor_api", "Cursor API"), registered_names }]), ["cursor_api"]);
});
