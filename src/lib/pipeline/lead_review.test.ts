import assert from "node:assert/strict";
import test from "node:test";
import { reviewLeads, type ReviewEntry } from "./lead_review";

const now = new Date("2026-12-31T09:00:00Z");
const title = "Codex introduces cloud session controls";
const lead = {
  title, url: "https://openai.com/index/story", type: "news" as const, domain: "openai.com",
  snippet: null, provider: "tavily", published_at_utc: null,
};
const origin = {
  ...lead, url: "https://openai.com/index/announcement", provider: "origin",
  published_at_utc: "2026-12-31T17:00:00+09:00",
};
const entry: ReviewEntry = {
  keyword: { keyword: "Codex", rank: 4, top_source_url: lead.url, summary_short: "코덱스 세션 설정",
    summary_short_en: title + "." },
  sources: [lead, origin],
};

test("lead comparison identifies an alternative, without changing the link or its date", () => {
  const before = structuredClone(entry);
  const stats = reviewLeads([entry], now);
  assert.deepEqual(stats, { checked: 1, dayOnly: 0, missingDate: 1, withRecentOrigin: 1, ambiguous: 0,
    candidateRanks: [4], indirectRanks: [], dateClaimRanks: [], numericClaimRanks: [], unavailable: 0 });
  assert.deepEqual(entry, before);
  assert.doesNotMatch(JSON.stringify(stats), /https|Codex|tavily|origin"/);
});

test("a recent result alone is never a reason to switch leads", () => {
  for (const change of [
    { title: "Codex new pricing" }, { title: "Other product introduces cloud session controls" },
    { title: title + " v3.1-rc2" }, { title: title + " b13844" }, { provider: "exa" },
    { published_at_utc: "2026-12-30T08:59:59Z" }, { published_at_utc: "2026-12-31" },
    { published_at_utc: "2027-01-01T00:00:00Z" }, { published_at_utc: null },
    { url: "https://report.koraia.org/a#article-1" }, { domain: "finance.yahoo.com" },
    { url: "http://openai.com/index/announcement" },
  ]) {
    assert.deepEqual(reviewLeads([{ ...entry, sources: [lead, { ...origin, ...change }] }], now)
      .candidateRanks, [], JSON.stringify(change));
  }
  for (const summary_short_en of ["", title + " b13842", "Codex announces pricing"]) {
    const changed = { ...entry, keyword: { ...entry.keyword, summary_short_en } };
    assert.deepEqual(reviewLeads([changed], now).candidateRanks, []);
  }
});

test("ambiguous, absent and already dated leads stay separate", () => {
  const stats = reviewLeads([
    { ...entry, sources: [origin] },
    { ...entry, sources: [{ ...lead, published_at_utc: origin.published_at_utc }, origin] },
    { ...entry, sources: [lead, origin, { ...origin, url: origin.url + "-second" }] },
    { ...entry, keyword: { ...entry.keyword, top_source_url: null } },
  ], now);
  assert.equal(stats.checked, 3);
  assert.equal(stats.ambiguous, 1);
  assert.equal(stats.missingDate, 1);
  assert.equal(stats.unavailable, 1);
  assert.deepEqual(stats.candidateRanks, []);
});

test("calendar-day changelog timestamps cannot support exact recency", () => {
  const estimated = { ...origin, url: "https://ai.google.dev/gemini-api/docs/changelog#:~:text=Codex" };
  const stats = reviewLeads([
    { ...entry, sources: [lead, estimated] },
    { ...entry, keyword: { ...entry.keyword, top_source_url: estimated.url }, sources: [estimated] },
  ], now);
  assert.equal(stats.dayOnly, 1);
  assert.equal(stats.missingDate, 1);
  assert.equal(stats.withRecentOrigin, 0);
  assert.deepEqual(stats.candidateRanks, []);
});

test("a discovery directory or lookalike hostname is not a first-party release", () => {
  for (const domain of ["producthunt.com", "openai.com.other.example"]) {
    const indirect = { ...origin, domain, url: "https://" + domain + "/index/codex" };
    const result = reviewLeads([{ ...entry, sources: [lead, indirect] }], now);
    assert.deepEqual(result.candidateRanks, []);
    assert.deepEqual(result.indirectRanks, [4]);
  }
});

test("matching text cannot override different release IDs or document positions", () => {
  for (const [domain, prefix, suffix] of [
    ["github.com", "/owner/repo/releases/tag/b1384", "2"],
    ["arxiv.org", "/abs/2612.12345v", "1"],
    ["openai.com", "/index/doc#notice-", "1"],
  ]) {
    const url = "https://" + domain + prefix;
    const original = { ...lead, domain, url: url + suffix };
    const alternative = { ...origin, domain, url: url + "4" };
    const stats = reviewLeads([{ keyword: { ...entry.keyword, top_source_url: original.url },
      sources: [original, alternative] }], now);
    assert.deepEqual([...stats.candidateRanks, ...stats.indirectRanks], []);
  }
});

test("relative dates and quantified claims require a manual check of the evidence", () => {
  for (const claim of ["today", "at $9", "50% cheaper", "2x faster", "3배"]) {
    const keyword = { ...entry.keyword, summary_short_en: title + " " + claim };
    const report = reviewLeads([{ ...entry, keyword }], now);
    assert.deepEqual(report.candidateRanks, []);
    assert.deepEqual([...report.numericClaimRanks, ...report.dateClaimRanks], [4]);
  }
});
