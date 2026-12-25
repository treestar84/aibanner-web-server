import assert from "node:assert/strict";
import test from "node:test";

import { buildEvidenceNames, classifyEvidence, prepareArticle, sharesSpecificWord } from "./evidence_match";

function classify(keyword: string, title: string, summary = "", aliases: string[] = []) {
  return classifyEvidence(buildEvidenceNames(keyword, aliases), prepareArticle({ title, summary }));
}

test("제목에 이름이 그대로 나오면 근거로 쓴다", () => {
  assert.equal(classify("Claude Opus 5.6", "Anthropic launches Claude Opus 5.6"), "title");
  assert.equal(classify("Claude Opus 5.6", "Opus 5.6 is here"), "title");
  assert.equal(classify("Claude Opus 5.6", "클로드 오푸스 5.6 써 봤습니다"), "title");
  assert.equal(classify("OpenSpec", "Open Spec: spec-driven development"), "title");
  assert.equal(classify("DeepSeek 하네스", "DeepSeek, 하네스를 공개하다"), "title");
});

test("낱말만 흩어져 있는 글은 근거가 아니다", () => {
  assert.equal(
    classify("Gemini Live", "Gemini CLI adds a plan mode", "We streamed a live coding session last week."),
    "none"
  );
  assert.equal(
    classify("Agent Memory", "An agent that writes tests", "It keeps running when the machine is out of memory."),
    "none"
  );
});

test("다른 버전을 다룬 글은 근거가 아니다", () => {
  assert.equal(classify("Claude Opus 5.6", "Claude Opus 5.5 review"), "none");
  assert.equal(classify("Gemini 4 Flash", "Gemini 3.8 Flash pricing"), "none");
});

test("버전이 안 적힌 글과 요약에만 나온 글은 확인이 필요하다", () => {
  assert.equal(classify("Claude Opus 5.6", "Claude Opus tips for beginners"), "mention");
  assert.equal(classify("Gemini Live", "Google I/O recap", "Google also showed Gemini Live on stage."), "mention");
});

test("한 낱말 이름은 흔한 낱말과 섞지 않는다", () => {
  assert.equal(classify("FARM", "Inside a giant server farm"), "none");
  assert.equal(classify("FARM", "FARM: a framework for agents"), "title");
});

test("회사가 적힌 이름은 그 회사 이야기일 때만 근거가 된다", () => {
  assert.equal(classify("OpenAI Voyager", "Voyager 1 phones home from interstellar space"), "none");
  assert.equal(classify("OpenAI Voyager", "OpenAI shows Voyager"), "title");
});

test("별칭이 더 넓은 이름이면 쓰지 않는다", () => {
  assert.equal(classify("DeepSeek Harness", "DeepSeek raises funding", "", ["DeepSeek"]), "none");
  assert.equal(classify("DeepSeek Harness", "딥시크 하네스 사용기", "", ["딥시크 하네스"]), "title");
});

test("AI가 줄 번호를 잘못 적은 글을 걸러 낸다", () => {
  const names = buildEvidenceNames("Amazon Instinct partnership", []);
  assert.equal(sharesSpecificWord(names, prepareArticle({ title: "Amazon signs a deal with Instinct", summary: "" })), true);
  assert.equal(sharesSpecificWord(names, prepareArticle({ title: "Rust 1.99 released", summary: "" })), false);
});

test("이름이 같아도 번호가 다른 글은 근거로 쓰지 않는다", () => {
  const names = buildEvidenceNames("openai-python v3.45.0", ["openai-python"]);
  const judge = (title: string, summary = "") => {
    const article = prepareArticle({ title, summary });
    return classifyEvidence(names, article) !== "none" || sharesSpecificWord(names, article);
  };
  assert.equal(judge("openai/openai-python v3.45.0: v3.45.0"), true);
  assert.equal(judge("openai/openai-python v3.44.0: v3.44.0"), false);
  assert.equal(judge("openai-python 3.45 adds realtime helpers"), true, "번호를 짧게 적은 글");
  assert.equal(judge("What changed since openai-python 3.44.0", "Upgrading to 3.45.0 is simple."), true, "이전 번호와 견준 글");
  assert.equal(judge("openai-python gets realtime helpers"), true, "번호를 안 적은 글");
});

test("GPT, Claude처럼 널리 쓰이는 이름만 겹치면 근거로 치지 않는다", () => {
  const shares = (keyword: string, title: string) =>
    sharesSpecificWord(buildEvidenceNames(keyword, []), prepareArticle({ title, summary: "" }));
  assert.equal(shares("GPT-6 Cyber", "Merge builds business tools with GPT"), false);
  assert.equal(shares("Gemini Titanium", "Google launches Titanium, its first cyber model"), true);
  assert.equal(shares("DeepSeek 투자 유치", "DeepSeek doubled its latest round's size"), true, "한글 이름과 영어 기사");
});
