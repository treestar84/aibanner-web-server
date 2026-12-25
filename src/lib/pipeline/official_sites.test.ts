import assert from "node:assert/strict";
import test from "node:test";

import { isOfficialSource } from "@/lib/pipeline/official_sites";

const kimi = { keyword: "Moonshot Kimi 3.2" };

test("only the company behind the keyword counts as official", () => {
  assert.equal(isOfficialSource("https://platform.kimi.ai/docs/guide/kimi-k3-2-flash", kimi), true);
  assert.equal(isOfficialSource("https://qz.com/moonshot-kimi", kimi), false);
  assert.equal(isOfficialSource("https://openai.com/index/gpt", kimi), false);
  assert.equal(isOfficialSource("https://www.anthropic.com/news/x", { keyword: "Claude Opus 5" }), true);
  assert.equal(isOfficialSource("https://openai.com/index/x", { keyword: "GPT-6.2" }), true);
  assert.equal(
    isOfficialSource("https://mistral.ai/news/x", { keyword: "미스트랄 5", keyword_en: "Mistral 5" }),
    true
  );
});

test("pages people write themselves are never official", () => {
  const gpt = { keyword: "ChatGPT" };
  assert.equal(isOfficialSource("https://community.openai.com/t/1", gpt), false);
  assert.equal(isOfficialSource("https://chat.deepseek.com/share/1", { keyword: "DeepSeek v4.1" }), false);
  assert.equal(isOfficialSource("https://ollama.com/someone/model", { keyword: "Ollama" }), false);
  assert.equal(isOfficialSource("https://ollama.com/blog/new", { keyword: "Ollama" }), true);
});

test("look-alike hosts, names and broken addresses are refused", () => {
  assert.equal(isOfficialSource("https://notopenai.com/x", { keyword: "OpenAI" }), false);
  assert.equal(isOfficialSource("https://openai.com.evil.example/x", { keyword: "OpenAI" }), false);
  assert.equal(isOfficialSource("https://ai.meta.com/blog", { keyword: "Metaphor search" }), false);
  assert.equal(isOfficialSource("", { keyword: "OpenAI" }), false);
});
