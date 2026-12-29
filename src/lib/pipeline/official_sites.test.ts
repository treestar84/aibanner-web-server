import assert from "node:assert/strict";
import test from "node:test";

import { isOfficialSource, sourceFlags } from "@/lib/pipeline/official_sites";

test("목록에 실은 대표 링크와 공식 발표는 서로 독립적으로 표시한다", () => {
  const keyword = { keyword: "Claude Opus 5", top_source_url: "https://example.com/article" };
  assert.deepEqual(sourceFlags(keyword.top_source_url, keyword), { isPrimary: true, isOfficial: false });
  assert.deepEqual(sourceFlags("https://www.anthropic.com/news/x", keyword), { isPrimary: false, isOfficial: true });
  assert.equal(sourceFlags("", { ...keyword, top_source_url: null }).isPrimary, false);
  for (const url of ["http://www.anthropic.com/news/x", "https://name@www.anthropic.com/news/x", "https://www.anthropic.com:8080/news/x"]) {
    assert.equal(isOfficialSource(url, keyword), false);
  }
});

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

test("third-party pages under a company's domain are not official", () => {
  assert.equal(isOfficialSource("https://apps.apple.com/us/app/x/id1", { keyword: "Apple Intelligence" }), false);
  assert.equal(isOfficialSource("https://stocks.apple.com/abc", { keyword: "Apple Intelligence" }), false);
  assert.equal(isOfficialSource("https://www.apple.com/newsroom/2026/12/x", { keyword: "Apple Intelligence" }), true);
  assert.equal(isOfficialSource("https://cloud.tencent.com/developer/article/1", { keyword: "Tencent Hy4.1" }), false);
  assert.equal(isOfficialSource("https://www.alibabacloud.com/blog/x", { keyword: "Qwen 3.8" }), false);
  assert.equal(isOfficialSource("https://www.kimi.ai/share/abc", kimi), false);
  assert.equal(isOfficialSource("https://kimi.moonshot.cn/share/abc", kimi), false);
  assert.equal(isOfficialSource("https://www.kimi.ai/blog/kimi-k3-2-flash", kimi), true);
});

test("look-alike hosts, names and broken addresses are refused", () => {
  assert.equal(isOfficialSource("https://notopenai.com/x", { keyword: "OpenAI" }), false);
  assert.equal(isOfficialSource("https://openai.com.evil.example/x", { keyword: "OpenAI" }), false);
  assert.equal(isOfficialSource("https://ai.meta.com/blog", { keyword: "Metaphor search" }), false);
  assert.equal(isOfficialSource("", { keyword: "OpenAI" }), false);
});
