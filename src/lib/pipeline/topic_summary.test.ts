import assert from "node:assert/strict";
import test from "node:test";
import OpenAI from "openai";

import {
  findUnsupportedNames,
  findUnsupportedNumbers,
  reviewSummary,
  trimToSentence,
  writeTopicSummary,
  type TopicSummaryInput,
} from "./topic_summary";

const FACTS = "Acme released Widget 3 on December 20, 2026. It costs $15 a month and reads 1,000,000 tokens. ".repeat(8);
const INPUT: TopicSummaryInput = {
  keyword: "Widget 3",
  articles: [{ title: "Acme releases Widget 3", text: FACTS, domain: "acme.com", publishedAt: "2026-12-20T00:00:00Z" }],
  background: [],
  fullTexts: [],
};
const GOOD_KO = `Acme가 12월 20일 Widget 3을 내놓았습니다. ${"한 번에 100만 토큰을 읽고 요금은 한 달에 15달러입니다. ".repeat(6)}`.trim();
const reply = (ko: string, en = "Acme released Widget 3 for $15 a month.") =>
  JSON.stringify({ summary_ko: ko, summary_en: en, tags_ko: ["Acme", "#출시"], tags_en: ["Acme"] });

async function withReplies<T>(replies: Array<string | Error>, work: () => Promise<T>) {
  const originalPost = OpenAI.prototype.post;
  const originalKey = process.env.OPENAI_API_KEY;
  const originalWarn = console.warn;
  const bodies: Array<Record<string, unknown>> = [];
  process.env.OPENAI_API_KEY = "unit-test-key";
  console.warn = () => {};
  OpenAI.prototype.post = (async (_path: string, options: { body: Record<string, unknown> }) => {
    bodies.push(structuredClone(options.body));
    const next = replies[bodies.length - 1];
    if (next === undefined) throw new Error("unexpected extra call");
    if (next instanceof Error) throw next;
    return { choices: [{ message: { content: next } }] };
  }) as unknown as typeof originalPost;
  try {
    return { result: await work(), bodies };
  } finally {
    OpenAI.prototype.post = originalPost;
    console.warn = originalWarn;
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
}

test("한국어와 영어 요약을 한 번의 요청으로 받는다", async () => {
  const { result, bodies } = await withReplies([reply(GOOD_KO)], () => writeTopicSummary(INPUT));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].model, process.env.OPENAI_SUMMARY_MODEL ?? "gpt-6-luna");
  assert.equal(result?.ko.summary, GOOD_KO);
  assert.deepEqual(result?.ko.bullets, ["#Acme", "#출시"]);
  assert.match(result!.en.summary, /Widget 3/);
});

test("기준에 못 미치면 까닭을 알려 주고 한 번만 다시 쓰게 한다", async () => {
  const { result, bodies } = await withReplies([reply("Widget 3이 혁신적입니다."), reply(GOOD_KO)], () => writeTopicSummary(INPUT));
  assert.equal(bodies.length, 2);
  assert.match(JSON.stringify(bodies[1].messages), /혁신적/);
  assert.equal(result?.ko.summary, GOOD_KO);

  const worse = await withReplies([reply("짧은 첫 글입니다."), reply("혁신적")], () => writeTopicSummary(INPUT));
  assert.equal(worse.bodies.length, 2, "세 번째 요청은 하지 않는다");
  assert.equal(worse.result?.ko.summary, "짧은 첫 글입니다.");
});

test("다시 쓰기에 실패하면 첫 글을 쓰고, 처음부터 실패하면 꾸며 내지 않는다", async () => {
  const kept = await withReplies([reply("짧은 첫 글입니다."), new Error("down")], () => writeTopicSummary(INPUT));
  assert.equal(kept.result?.ko.summary, "짧은 첫 글입니다.");
  assert.equal((await withReplies([new Error("down")], () => writeTopicSummary(INPUT))).result, null);
  assert.equal((await withReplies(["not json"], () => writeTopicSummary(INPUT))).result, null);
});

test("자료가 없으면 AI를 부르지 않는다", async () => {
  const { result, bodies } = await withReplies([], () => writeTopicSummary({ ...INPUT, articles: [] }));
  assert.equal(result, null);
  assert.equal(bodies.length, 0);
});

test("자료에 없는 숫자와 이름을 찾아낸다", () => {
  assert.deepEqual(findUnsupportedNumbers("100만 토큰, 월 15달러", FACTS), []);
  assert.deepEqual(findUnsupportedNumbers("월 49.9달러", FACTS), ["49.9"]);
  assert.deepEqual(findUnsupportedNames("Acme와 Globex가 손잡았습니다", FACTS), ["Globex"]);
});

test("자료가 적을 때는 짧은 글을 나무라지 않는다", () => {
  assert.deepEqual(reviewSummary("Acme가 새 도구를 냈습니다.", "", "Acme shipped a tool"), []);
  assert.equal(reviewSummary("Acme가 새 도구를 냈습니다.", "", FACTS).length, 1);
});

test("긴 글은 문장이 끝나는 자리에서 자른다", () => {
  assert.equal(trimToSentence("첫 문장입니다. 둘째 문장은 아주 깁니다.", 12), "첫 문장입니다.");
  assert.equal(trimToSentence("버전 5.6이 나왔습니다. 끝.", 14), "버전 5.6이 나왔습니다.");
  assert.equal(trimToSentence("마침표가 없는 아주 긴 글", 8), "마침표가 없는…");
});

test("feed timestamps and the processing date do not become evidence of a launch date", async () => {
  const input = {
    ...INPUT,
    articles: INPUT.articles.map(article => ({ ...article, publishedAt: "2027-01-01T05:00:00Z" })),
    background: [{ title: "Report", domain: "example.org", text: "", publishedAt: "2027-01-02T05:00:00Z" }],
  };
  const { bodies } = await withReplies([reply(GOOD_KO)], () => writeTopicSummary(input));
  assert.equal(bodies.length, 1);
  const [system, user] = bodies[0].messages as Array<{ content: string }>;
  assert.doesNotMatch(user.content, /Today:|2027-01-0[12]/);
  assert.match(user.content, /December 20, 2026/);
  assert.match(system.content, /event date/i);
});

test("a feed day, keyword, or two unrelated small numbers cannot supply a release day", async () => {
  const base = { ...INPUT, keyword: "Widget 3 · January 1, 2027",
    articles: [{...INPUT.articles[0], publishedAt:"2027-01-01T00:00:00Z",
      text: "Widget 3 has 1 mode for 1 user. Submitted on December 30, 2026."}] };
  const { result, bodies } = await withReplies([
    reply("1월 1일 Widget 3을 공개했습니다.", "Widget 3 launched on January 1."),
  ], () => writeTopicSummary(base));
  assert.equal(bodies.length, 1, "checking an unsupported date must not trigger a generation call");
  assert.equal(result, null, "let the caller use the existing headline or last good copy");
});

test("dates in either language must be grounded in text actually sent to the model", async () => {
  const input = { ...INPUT, articles: [{ ...INPUT.articles[0], text: "Beta opened on Dec. 20, 2026." }] };
  for (const [ko, en] of [
    ["12월 22일 시작했습니다.", "Beta opened on December 20."],
    ["12월 20일 시작했습니다.", "Beta opened on 22nd December."],
    ["2026년 12월 21일부터입니다.", "Beta opened on 2026-12-20."],
    ["시작했습니다.", "Beta opened January 2."],
  ]) {
    const { result, bodies } = await withReplies([reply(ko, en)], () => writeTopicSummary(input));
    assert.equal(result, null);
    assert.equal(bodies.length, 1);
  }
  const outside = { ...input, fullTexts: [{domain:"test.com", text:"x".repeat(8000)+" January 1."}] };
  const { result } = await withReplies([reply(GOOD_KO, "Beta opened January 1.")],
    () => writeTopicSummary(outside));
  assert.equal(result, null);
});

test("an existing rewrite may recover a date but may not replace grounded copy with an unsupported day", async () => {
  const wrong = GOOD_KO.replace("12월 20일", "12월 21일");
  const earlier = await withReplies([reply("12월 20일 시작했습니다."), reply(wrong)], () => writeTopicSummary(INPUT));
  assert.equal(earlier.bodies.length, 2);
  assert.equal(earlier.result?.ko.summary, "12월 20일 시작했습니다.");
  const later = await withReplies([reply("12월 21일 시작했습니다."), reply(GOOD_KO)], () => writeTopicSummary(INPUT));
  assert.equal(later.bodies.length, 2);
  assert.equal(later.result?.ko.summary, GOOD_KO);
  const neither = await withReplies([reply("12월 21일 시작했습니다."), new Error("down")], () => writeTopicSummary(INPUT));
  assert.equal(neither.bodies.length, 2);
  assert.equal(neither.result, null);
});

test("prefer an equally short grounded rewrite to an unsupported date", async () => {
  const { result, bodies } = await withReplies([
    reply("12월 21일 시작했습니다."), reply("12월 20일 시작했습니다."),
  ], () => writeTopicSummary(INPUT));
  assert.equal(bodies.length, 2);
  assert.equal(result?.ko.summary, "12월 20일 시작했습니다.");
});
