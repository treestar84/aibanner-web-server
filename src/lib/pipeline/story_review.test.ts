import assert from "node:assert/strict";
import test from "node:test";
import { observe } from "./publication_review";
import { matchedSubject, reviewStories, type Subject } from "./story_review";

const article = { url: "https://news.example/announcement", domain: "news.example",
  title: "Claude Code adds offline support" };
const base: Subject = { rank: 2, name: "Claude Code", protected: false, links: [article] };
const alias = { ...base, rank: 7, name: "Claude-Code" };

test("compares direct rank pairs, preserving raw inputs and withholding article text", () => {
  const rows = [base, { ...alias, links: [{ ...article, url: article.url + "?utm_medium=feed" }] }];
  const before = structuredClone(rows);
  const stats = reviewStories(rows);
  assert.deepEqual(rows, before);
  assert.equal(stats.candidates, 1);
  assert.deepEqual(stats.pairs, [[2, 7]]);
  assert.doesNotMatch(JSON.stringify(stats), /https|Claude|offline|news\.example/);
});

test("partial intersections are not transitive, and a shared article cannot override conflicts", () => {
  const next = { ...article, url: article.url + "-next" };
  const chain = reviewStories([base, { ...alias, links: [article, next] },
    { ...base, rank: 8, links: [next] }]);
  assert.equal(chain.shared, 2);
  assert.equal(chain.sameSet, 0);
  assert.equal(chain.candidates, 0);
  for (const change of [
    { protected: true }, { name: "Gemini" }, { name: "Claude Code b13842" },
    { name: "Claude Code beta" }, { links: [{ ...article, title: article.title + " delayed" }] },
    { incomplete: true }, { lead: null }, { lead: next.url },
    { links: [article, { ...article, url: "https://news.example/" }] },
    { links: [article, { ...article, url: article.url + "?token=demo" }] },
  ]) {
    assert.equal(reviewStories([base, { ...alias, ...change }]).candidates, 0, JSON.stringify(change));
  }
  assert.equal(reviewStories([{ ...base, lead: article.url }, { ...alias, lead: article.url }]).candidates, 1);
});

test("documents with multiple changelog positions stay distinct and boost-only items are excluded", () => {
  const input = { ...article, sourceDomain: "ai.google.dev", feedTitle: "Gemini", lang: "en",
    publishedAt: new Date(), tier: "P1_CONTEXT" as const, summary: "" };
  const url = "https://ai.google.dev/gemini-api/docs/changelog#:~:text=";
  const row = matchedSubject({ rank: 3, keyword: { keyword: "Gemini", candidates: { matchedItems: new Set([0, 1, 2]) } } },
    [{ ...input, link: url + "new" }, { ...input, link: url + "older" },
      { ...input, link: "https://report.koraia.org/notice#article-55" }], false);
  assert.equal(row.links.length, 2);
  assert.equal(reviewStories([row]).fragmentCollisions, 1);
});

test("review failures and the kill switch cannot invalidate publication", () => {
  const old = process.env.PUBLICATION_REVIEW_DISABLED;
  try {
    delete process.env.PUBLICATION_REVIEW_DISABLED;
    assert.deepEqual(observe(() => { throw Error("private cause"); }), { status: "unavailable" });
    process.env.PUBLICATION_REVIEW_DISABLED = "1";
    let touched = false;
    assert.deepEqual(observe(() => { touched = true; return {}; }), { status: "disabled" });
    assert.equal(touched, false);
  } finally {
    if (old == null) delete process.env.PUBLICATION_REVIEW_DISABLED;
    else process.env.PUBLICATION_REVIEW_DISABLED = old;
  }
});

test("a shared launch with distinct topic names can be reviewed without merging aliases", () => {
  const url = "https://www.producthunt.com/posts/remote-for-aware-sessions";
  const row = { ...base, lead: url, summary: "Remote for Aware Sessions가 공개되었습니다.",
    links: [{ url, domain: "producthunt.com", title: "Remote for Aware Sessions — Share a session" }] };
  const related = { ...row, rank: 9, name: "Agent live session" };
  const stats = reviewStories([row, related]);
  assert.deepEqual(stats.relatedLaunches, [[2, 9]]);
  assert.equal(stats.candidates, 0);
  for (const change of [{ protected: true }, { name: "Agent v2.1" }, { summary: "Other release" }]) {
    assert.deepEqual(reviewStories([row, { ...related, ...change }]).relatedLaunches, []);
  }
});

test("a project home with the same explicit release is related only, never an event key", () => {
  const url = "https://github.com/owner/project";
  const row = { ...base, lead: url, summary: "Project v1.1.4 출시",
    links: [{ url, domain: "github.com", title: "owner/project — developer workspace" }] };
  const other = { ...row, rank: 3, summary: "Project v1.1.4 uses Framework v2" };
  const result = reviewStories([row, other]);
  assert.deepEqual(result.relatedProjects, [[2, 3]]);
  assert.equal(result.shared, 0);
  assert.equal(result.candidates, 0);
  for (const summary of ["Project", "v1.1.5", "v1.1.4-rc.1", "v1.1.4 beta", "v1.1.4 and b13844"]) {
    assert.deepEqual(reviewStories([row, { ...other, summary }]).relatedProjects, []);
  }
});
