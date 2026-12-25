import assert from "node:assert/strict";
import test from "node:test";

import { compareTopicNames, parseTopicIdentity, type TopicRelation } from "./topic_identity";

// 운영 기록에 실제로 나온 이름들로 만든 표. 기준을 바꿀 때는 여기에 사례를 먼저 더한다.
type Pair = readonly [left: string, right: string];

const SAME: Record<string, readonly Pair[]> = {
  "띄어쓰기, 대소문자, 하이픈": [
    ["OpenSpec", "Open Spec"],
    ["Claude Code", "claude-code"],
    ["GPT-6 Luna", "gpt 6 luna"],
    ["DeepSeek Harness", "Deep Seek Harness"],
    ["llama.cpp", "Llama.cpp"],
  ],
  "한글과 영문": [
    ["클로드 코드", "Claude Code"],
    ["제미나이 라이브", "Gemini Live"],
    ["바이브코딩", "바이브 코딩"],
    ["바이브 코딩", "vibe coding"],
    ["MCP 서버", "MCP Server"],
    ["MCP서버", "MCP Servers"],
    ["클로드 오푸스 5.6", "Claude Opus 5.6"],
    ["클로드 오퍼스 5.6", "Claude Opus 5.6"],
    ["GPT-6 아스트라", "GPT-6 Astra"],
    ["오픈AI GPT-6 루나", "GPT-6 Luna"],
    ["제미나이 헬륨", "Gemini Helium"],
    ["나노바나나 2", "Nano Banana 2"],
    ["노트북LM", "NotebookLM"],
    ["텐센트 훈위안 3", "Tencent Hunyuan 3"],
  ],
  "회사 이름이 붙고 안 붙고": [
    ["OpenAI GPT-6", "GPT-6"],
    ["Anthropic Claude Opus 5.6", "Claude Opus 5.6"],
    ["Google Gemini Live", "Gemini Live"],
    ["Opus 5.6", "Claude Opus 5.6"],
    ["NVIDIA Nemotron 3", "Nemotron 3"],
  ],
  "출시·공개 같은 꼬리말": [
    ["Claude Opus 5.6 출시", "Claude Opus 5.6"],
    ["Introducing Gemini Live", "Gemini Live"],
    ["GPT-6 Luna 공개", "GPT-6 Luna"],
    ["New Claude Skills", "Claude Skills"],
  ],
  "버전 표기만 다름": [
    ["Codex CLI v0.163.0", "Codex CLI 0.163.0"],
    ["Codex CLI 0.163", "Codex CLI 0.163.0"],
    ["Qwen3.8", "Qwen 3.8"],
    ["Claude Opus 4-6", "Claude Opus 4.6"],
    ["Ollama v0.40.0", "Ollama 0.40"],
  ],
  "줄임말, 단수와 복수, 낱말 순서": [
    ["Model Context Protocol", "MCP"],
    ["Agent Skills", "Agent Skill"],
    ["AI Agent Skills", "Agent Skills"],
    ["Claude 5.6 Opus", "Claude Opus 5.6"],
  ],
};

const DIFFERENT: Record<string, readonly Pair[]> = {
  "버전이 다름": [
    ["Claude Opus 5.5", "Claude Opus 5.6"],
    ["GPT-6", "GPT-6.3"],
    ["GPT-5", "GPT-6"],
    ["Gemini 3.8 Flash", "Gemini 4 Flash"],
    ["Codex CLI 0.157.0", "Codex CLI 0.163.0"],
    ["Codex 0.163.0-alpha.11", "Codex 0.163.0-alpha.12"],
    ["Codex 0.163.0-alpha.11", "Codex 0.163.0"],
    ["클로드 오푸스 5.5", "Claude Opus 5.6"],
    ["클로드 오퍼스 5.5", "Claude Opus 5.6"],
  ],
  "등급이 다름": [
    ["Claude Opus 5.6", "Claude Sonnet 5.6"],
    ["Gemini 3.8 Flash", "Gemini 3.8 Pro"],
    ["GPT-6 Luna", "GPT-6 Astra"],
    ["GPT-6 mini", "GPT-6 nano"],
    ["클로드 오퍼스 5.6", "Claude Sonnet 5.6"],
  ],
  "같은 회사의 다른 제품": [
    ["Gemini Live", "Gemini Robotics"],
    ["Claude Code Skills", "Claude Code Hooks"],
    ["Claude Code", "Claude Desktop"],
    ["Codex CLI", "Codex Cloud"],
  ],
  "이름은 같고 회사가 다름": [
    ["GitHub Copilot", "Microsoft Copilot"],
    ["OpenAI Agents SDK", "Google Agents SDK"],
    ["AWS Frontier Agents", "OpenAI Frontier Agents"],
  ],
  "같은 대상의 다른 사건": [
    ["Claude 가격 인상", "Claude 장애"],
    ["Cursor 인수", "Cursor 가격"],
  ],
};

// 관련은 있지만 한쪽이 더 좁다. 같다고 보지 않는다.
const RELATED: readonly Pair[] = [
  ["Gemini 3.8", "Gemini 3.8 Flash"],
  ["Claude", "Claude Code"],
  ["Claude Code", "Claude Code Skills"],
  ["Claude Code", "Claude Code 2.1.358"],
  ["DeepSeek", "DeepSeek Harness"],
  ["Copilot", "GitHub Copilot"],
  ["Claude Opus 5.6", "Claude Opus 5.6 가격"],
  ["Vercel", "Vercel AI Gateway"],
];

function assertRelation(pairs: readonly Pair[], expected: TopicRelation, group: string): void {
  for (const [left, right] of pairs) {
    assert.equal(compareTopicNames(left, right), expected, `${group}: "${left}" ↔ "${right}"`);
    assert.equal(compareTopicNames(right, left), expected, `${group} (순서 바꿈): "${right}" ↔ "${left}"`);
  }
}

for (const [group, pairs] of Object.entries(SAME)) {
  test(`같은 소식으로 묶는다: ${group}`, () => {
    assertRelation(pairs, "same", group);
    for (const [left, right] of pairs) {
      assert.equal(parseTopicIdentity(left).key, parseTopicIdentity(right).key, `key: "${left}" ↔ "${right}"`);
    }
  });
}

for (const [group, pairs] of Object.entries(DIFFERENT)) {
  test(`다른 소식으로 나눈다: ${group}`, () => {
    assertRelation(pairs, "different", group);
    for (const [left, right] of pairs) {
      assert.notEqual(parseTopicIdentity(left).key, parseTopicIdentity(right).key, `key: "${left}" ↔ "${right}"`);
    }
  });
}

test("한쪽이 더 자세한 이름은 같다고 단정하지 않는다", () => {
  assertRelation(RELATED, "related", "related");
  for (const [left, right] of RELATED) {
    assert.notEqual(parseTopicIdentity(left).key, parseTopicIdentity(right).key, `key: "${left}" ↔ "${right}"`);
  }
});

test("흔한 말만 겹치거나 겹치는 말이 없으면 이름으로 판단하지 않는다", () => {
  assertRelation([
    ["Agent Memory", "Voice Agent"],
    ["Cursor", "Windsurf"],
    ["OpenAI Voyager", "Sora"],
  ], "unknown", "unknown");
});

test("모르는 한글 낱말이 남으면 다른 소식이라고 단정하지 않는다", () => {
  // 새 제품의 한글 표기는 낱말표보다 늘 먼저 나온다.
  assertRelation([
    ["RTX 스피어", "RTX Sphere"],
    ["Cursor AI 검색", "Cursor AI Search"],
  ], "unknown", "한글 표기");
  // 버전이 다르면 한글이 섞여 있어도 다른 소식이다.
  assert.equal(compareTopicNames("RTX 스피어 2", "RTX Sphere 3"), "different");
});

test("회사 이름만 다른 개발 도구와 회사를 섞지 않는다", () => {
  assert.notEqual(parseTopicIdentity("Vercel AI").key, parseTopicIdentity("Vercel").key);
  assert.notEqual(parseTopicIdentity("OpenAI").key, parseTopicIdentity("OpenAI API").key);
});

test("seriesKey는 패치와 시험판 번호만 지우고 정식 버전은 남긴다", () => {
  const series = (name: string) => parseTopicIdentity(name).seriesKey;
  assert.equal(series("Codex CLI 0.163.0-alpha.11"), series("Codex CLI 0.157.2"));
  assert.equal(series("llama.cpp b13683"), series("llama.cpp b13702"));
  assert.notEqual(series("Claude Opus 5.5"), series("Claude Opus 5.6"));
  assert.notEqual(series("GPT-5"), series("GPT-6"));
});

test("숫자가 길게 이어진 제목도 바로 처리한다", () => {
  const startedAt = performance.now();
  for (const tail of ["1".repeat(5_000), "1.".repeat(5_000), "1-".repeat(5_000)]) {
    parseTopicIdentity(`1-rc.${tail}x`);
  }
  assert.ok(performance.now() - startedAt < 1_000);
});

test("이름이 비어 있거나 기호뿐이어도 깨지지 않는다", () => {
  for (const name of ["", "   ", "?!", "🚀", "5.6"]) {
    assert.equal(typeof parseTopicIdentity(name).key, "string");
  }
  assert.notEqual(parseTopicIdentity("🚀").key, parseTopicIdentity("?!").key);
});
