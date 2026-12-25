import assert from "node:assert/strict";
import test from "node:test";
import OpenAI from "openai";
import { writeTopicSummary } from "./topic_summary";

test("summary generation keeps its Chat Completions wire contract", async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_SUMMARY_MODEL;
  process.env.OPENAI_API_KEY = "unit-test-key";
  process.env.OPENAI_SUMMARY_MODEL = "compat-test-model";
  const requests: Record<string, unknown>[] = [];
  try {
    global.fetch = (async (input, init) => {
      assert.equal(String(input), "https://api.openai.com/v1/chat/completions");
      assert.equal(init?.method, "POST");
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({
        id: "chatcmpl-test", object: "chat.completion", created: 0, model: "compat-test-model",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ summary_ko: "검증된 요약", summary_en: "Checked summary", tags_ko: ["변경 사항"], tags_en: ["change"] }) }, finish_reason: "stop" }],
      }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const result = await writeTopicSummary({
      keyword: "Test Model 2",
      articles: [{
        title: "Official Test Model 2 release", text: "A verified release.", domain: "example.com",
        publishedAt: "2026-10-31T00:00:00Z",
      }],
      background: [],
      fullTexts: [],
    });
    assert.equal(result?.ko.summary, "검증된 요약");
    assert.deepEqual(result?.ko.bullets, ["#변경 사항"]);
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.model, "compat-test-model");
    assert.equal(request.reasoning_effort, "low");
    assert.equal(request.max_completion_tokens, 1600);
    // 추론 모델은 temperature와 max_tokens를 받으면 요청을 거절한다.
    assert.equal("temperature" in request || "max_tokens" in request, false);
    assert.equal((request.response_format as { type: string }).type, "json_schema");
    assert.ok(JSON.stringify(request.messages).includes("Official Test Model 2 release"));
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_SUMMARY_MODEL;
    else process.env.OPENAI_SUMMARY_MODEL = previousModel;
  }
});

test("JSON-mode editor requests preserve response_format and response extraction", async () => {
  let calls = 0;
  const client = new OpenAI({
    apiKey: "unit-test-key",
    fetch: async (_input, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.response_format, { type: "json_object" });
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: '{"title":"새 제목","body":"새 본문"}' } }],
      }), { headers: { "content-type": "application/json" } });
    },
  });
  const response = await client.chat.completions.create({
    model: "compat-test-model", messages: [{ role: "user", content: "Return JSON" }],
    response_format: { type: "json_object" },
  });
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(response.choices[0].message.content!), { title: "새 제목", body: "새 본문" });
});
