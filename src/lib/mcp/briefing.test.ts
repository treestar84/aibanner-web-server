import assert from "node:assert/strict";
import test from "node:test";
import { briefingForTool } from "./briefing";
import { formatHotTopics } from "./markdown";

const date = "2027-01-01T06:00:00+09:00";
const now = Date.parse("2027-01-02T10:00:00+09:00");
const entry = {
  title: "Chip maker announces new AI accelerator",
  brief: "The new design focuses on training.",
  type: "single_brief", rank: 1,
  image_url: "https://example.org/omit",
  sources: [{ name: "Example [Research]", url: "https://example.org/a(b)", snippet: "omit" }],
};
const issue = {
  version: 1, lang: "en", count: 1, generated_at: date, korean_generated_at: date,
  edition_status: "ready", delayed: false, topics: [entry],
};

test("MCP returns a dated English issue with safe attribution, excluding article extracts and images", () => {
  const parsed = briefingForTool(issue, "en", now);
  assert.ok(parsed);
  assert.doesNotMatch(JSON.stringify(parsed), /omit/);
  const output = formatHotTopics(parsed, "en");
  assert.match(output, /^## AI Hot Topics \(2027-01-01 KST\)/);
  assert.ok(output.includes("Sources: [Example \\[Research\\]](https://example.org/a%28b%29)"));
  assert.doesNotMatch(output, /[가-힣]|last verified/);
  parsed.topics[0].sources[0].name = "GeekNews (전체)";
  assert.match(formatHotTopics(parsed, "en"), /\[GeekNews\]/);
  assert.match(formatHotTopics(parsed, "ko"), /GeekNews \(전체\)/);
});

test("an earlier issue can only be shown as the last verified edition", () => {
  for (const status of ["held", "failed"]) {
    const previous = { ...issue, edition_status: status, korean_generated_at: new Date(now).toISOString() };
    assert.equal(briefingForTool(previous, "en", now), null);
    const parsed = briefingForTool({ ...previous, delayed: true }, "en", now);
    assert.ok(parsed);
    const md = formatHotTopics(parsed, "en");
    assert.match(md, /last verified edition/);
    assert.match(md, /2027-01-01 KST/);
    assert.doesNotMatch(md, /today|2027-01-02/i);
  }
});

test("MCP declines raw or inconsistent English without substituting Korean or an empty source", () => {
  for (const override of [
    { lang: "ko" }, { count: 2 }, { edition_status: undefined }, { delayed: true },
    { generated_at: "not a timestamp" }, { korean_generated_at: undefined },
    { generated_at: new Date(now + 1).toISOString(), korean_generated_at: new Date(now + 1).toISOString() },
    { edition_status: "held", delayed: true },
    { topics: [{ ...entry, brief: "출시 소식" }] },
    { topics: [{ ...entry, sources: [] }] },
    { topics: [{ ...entry, sources: [{ name: "Example", url: "https://a:b@example.org" }] }] },
  ]) assert.equal(briefingForTool({ ...issue, ...override }, "en", now), null);
  const ko = { version: 1, lang: "ko", generated_at: date, count: 1, topics: [{ ...entry, title: "신제품" }] };
  const data = briefingForTool(ko, "ko", now);
  assert.ok(data);
  assert.match(formatHotTopics(data), /최신 AI 핫토픽 \(2027-01-01\)/);
});
