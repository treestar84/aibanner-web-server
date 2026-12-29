import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { collectHnItems } from "./hn_source";

const now = () => Math.floor(Date.now() / 1000);
function hit(title: string, path: string, age = 60) {
  return { title, url: "https://example.org/" + path, created_at_i: now() - age, points: 31, num_comments: 2 };
}

function mockHn(t: TestContext, respond: (tag: string, attempt: number, url: URL) => Response) {
  const requests: Record<string, number> = {};
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://hn.algolia.com");
    assert.ok(init?.signal);
    const tag = url.searchParams.get("tags")!;
    requests[tag] = (requests[tag] ?? 0) + 1;
    return respond(tag, requests[tag], url);
  };
  return requests;
}

const terms = async () => ["AI", "LLM", "OpenAI", "바이브 코딩", "Example Lab", "GPT"];

test("Hacker News 검색은 단어 선택을 허용하되 제목에 실제 주제나 구절이 있는 글만 쓴다", async (t) => {
  const requests = mockHn(t, (tag, _, url) => {
    if (tag !== "story") return Response.json({ hits: [] });
    const p = url.searchParams;
    assert.equal(p.get("optionalWords"), p.get("query"));
    assert.doesNotMatch(p.get("query")!, /\bOR\b/);
    assert.equal(p.get("restrictSearchableAttributes"), "title");
    assert.ok(p.get("query")!.split(" ").includes("llms"));
    assert.equal(p.get("typoTolerance"), "false");
    assert.equal(p.get("hitsPerPage"), "100");
    return Response.json({ hits: [
      hit("AI for all", "ai"), hit("Chairs and stools", "chair"), hit("OpenAI SDK", "openai"),
      hit("Example only", "example"), hit("EXAMPLE-Lab is here", "lab"), hit("New LLMs", "llms"),
      hit("바이브 코딩으로 만든 앱", "kr"), hit("GPT-6.3 update", "gpt"), hit("GPTastic", "other"),
    ] });
  });
  const report = await collectHnItems(24, terms);
  assert.deepEqual(report.items.map((x) => x.title), [
    "AI for all", "OpenAI SDK", "EXAMPLE-Lab is here", "New LLMs", "바이브 코딩으로 만든 앱", "GPT-6.3 update",
  ]);
  assert.deepEqual(requests, { front_page: 1, show_hn: 1, story: 1 });
  assert.equal(report.problems.length, 0);
});

test("검색어가 없어 호출 여유가 있을 때 Show HN 시간 초과는 한 번만 재시도하고 첫 화면의 중복 글과 점수 미달은 제외한다", async (t) => {
  const original = hit("First", "one");
  const requests = mockHn(t, (tag, n) => {
    if (tag === "front_page") return Response.json({ hits: [original] });
    if (tag !== "show_hn") return Response.json({ hits: [] });
    if (n === 1) throw new DOMException("Timed out", "TimeoutError");
    return Response.json({ hits: [original, { ...hit("Too low", "low"), points: 29 }, hit("Second", "two")] });
  });
  const report = await collectHnItems(24, async () => []);
  assert.deepEqual(requests, { front_page: 1, show_hn: 2 });
  assert.deepEqual(report.items.map((r) => [r.title, r.tier]), [["First", "P1_CONTEXT"], ["Second", "COMMUNITY"]]);
  assert.deepEqual(report.problems.map(p => p.part), ["search"]);
});

test("503과 요청 제한은 다른 경로의 글을 보존하고 429는 다시 보내지 않는다", async (t) => {
  const requests = mockHn(t, (tag) => {
    if (tag === "front_page") return Response.json({ hits: [hit("Retained", "one")] });
    return new Response(null, { status: tag === "show_hn" ? 503 : 429 });
  });
  const report = await collectHnItems(24, terms);
  assert.deepEqual(requests, { front_page: 1, show_hn: 1, story: 1 });
  assert.deepEqual(report.problems, [{ part: "Show HN", reason: "HTTP 503" }, { part: "search", reason: "HTTP 429" }]);
  assert.equal(report.items[0].title, "Retained");
});

test("검색 실패나 잘못된 한 행이 같은 응답의 정상 글을 누락시키지 않는다", async (t) => {
  const requests = mockHn(t, (tag) => {
    if (tag === "show_hn") return Response.json({ hits: [] });
    if (tag === "story") return new Response("malformed");
    return Response.json({ hits: [
      null, hit("   ", "empty"), { ...hit("local", "bad"), url: "http://localhost/no" },
      { ...hit("bad address", "broken"), url: "not a link" }, hit("expired", "expired", 90_000),
      hit("scheduled", "future", -300), { ...hit("Good", "good"), points: -1, num_comments: 3 },
    ] });
  });
  const report = await collectHnItems(24, terms);
  assert.deepEqual(requests, { front_page: 1, show_hn: 1, story: 1 });
  assert.deepEqual(report.items.map((r) => r.title), ["Good"]);
  assert.deepEqual(report.items[0].engagement, { score: 0, comments: 3 });
  assert.deepEqual(report.problems.map((r) => r.part), ["search"]);
  assert.equal(report.problems[0].reason, "Invalid Hacker News response");
});

test("검색어와 응답 크기에 상한을 두고 버전, 복합 이름, 불필요한 검색어를 구별한다", async (t) => {
  const requests = mockHn(t, (tag, _, url) => {
    if (tag === "front_page") return new Response("{}", { headers: { "Content-Length": "1048577" } });
    if (tag === "show_hn") return Response.json({ hits: [] });
    const query = url.searchParams.get("query")!;
    assert.ok(Buffer.byteLength(query) <= 512);
    assert.ok(query.includes("orion"));
    assert.doesNotMatch(query, /gateway/);
    assert.equal(url.searchParams.getAll("tags").length, 1);
    return Response.json({ hits: [
      hit("Orion 6.3 is here", "ok"), hit("Orion 6.35 is here", "wrong"), hit("Gateway release", "generic"),
      hit("An Orion nebula", "other"), hit("AI Gateway", "ai"),
    ] });
  });
  const report = await collectHnItems(24, async () => [
    "AI", "AI Gateway", "Orion 6.3", "test &tags=comment",
    ...Array.from({ length: 12 }, (_, i) => "주제".repeat(14) + i),
  ]);
  assert.deepEqual(requests, { front_page: 1, show_hn: 1, story: 1 });
  assert.deepEqual(report.items.map((x) => x.title), ["Orion 6.3 is here", "AI Gateway"]);
  assert.deepEqual(report.problems, [{ part: "front page", reason: "External response exceeds limit" }]);
});

test("세 경로를 모두 쓰면 시간 초과는 실패로 남기며 서버가 대기를 요구한 503은 반복하지 않는다", async (t) => {
  const requests = mockHn(t, (tag) => {
    if (tag === "front_page") return Response.json({ hits: [hit("Retained", "one")] });
    if (tag === "show_hn") throw new DOMException("Timed out", "TimeoutError");
    return new Response(null, { status: 503, headers: { "Retry-After": "300" } });
  });
  const report = await collectHnItems(24, terms);
  assert.deepEqual(requests, { front_page: 1, show_hn: 1, story: 1 });
  assert.equal(report.items.length, 1);
  assert.deepEqual(report.problems.map((p) => p.part), ["Show HN", "search"]);
});

test("미사용 요청 한 건은 경로 둘이 동시에 실패해도 한 번만 쓴다", async t => {
  const requests = mockHn(t, (tag, n) =>
    n === 1 ? new Response(null, { status: 503 }) : Response.json({ hits: [hit(tag, tag)] }));
  const report = await collectHnItems(24, async () => []);
  assert.equal(Object.values(requests).reduce((a, b) => a + b, 0), 3);
  assert.equal(report.items.length, 1);
  assert.equal(report.problems.length, 2);
});
