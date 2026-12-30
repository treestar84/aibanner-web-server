import test from "node:test";
import assert from "node:assert/strict";
import { projectInLead, summaryRepresentative } from "./representative_evidence";
import { resolveSnapshotSource } from "./source_category";

const margo = {
  provider: "origin", title: "klarkxy/margo — Local-first AI code review agent",
  domain: "github.com", url: "https://github.com/klarkxy/margo",
};
const copy = { summaryKo: "klarkxy가 Margo를 공개했다.", summaryEn: "" };
const alternative = {
  provider: "tavily", domain: "example.com", url: "https://example.com/ai-code-review-agent",
  title: "OpenAI code review agent for GitHub",
};

for (const { keyword, origin, other, summary } of [
  { keyword: "AI code review agent", origin: margo, other: alternative, summary: copy },
  {
    keyword: "AI agent design system",
    origin: {
      ...margo, url: "https://github.com/kwakseongjae/oh-my-design",
      title: "kwakseongjae/oh-my-design — Give your AI coding agent a design system",
    },
    other: { ...alternative, title: "UI UX Pro Max is an AI agent design system" },
    summary: { summaryKo: "", summaryEn: "On December 30 kwakseongjae released oh-my-design." },
  },
]) {
  test(keyword + " selects the project owner and repository in the lead over generic coverage", () => {
    for (const items of [[origin, other], [other, origin]]) {
      const chosen = resolveSnapshotSource(items, keyword, { ...summary, previousUrl: other.url });
      assert.equal(chosen.topSource, origin);
      assert.equal(chosen.primaryType, "news");
    }
  });
}

test("owner, repository, title, origin and exact host are all required for a project match", () => {
  assert.equal(projectInLead(margo, copy), true);
  for (const candidate of [
    { ...margo, url: margo.url.replace(".com", ".com.example.net") },
    { ...margo, url: margo.url + "/issues/1" },
    { ...margo, provider: "tavily" },
    { ...margo, title: "klarkxy/margo-plus — extension" },
  ]) assert.equal(projectInLead(candidate, copy), false);
  for (const lead of ["klarkxy Margo-plus", "Margo", "notklarkxy Margo", "klarkxy supermargo"]) {
    assert.equal(projectInLead(margo, { ...copy, summaryEn: "", summaryKo: lead }), false);
  }
});

test("matching an event requires title identity and a clear margin over generic coverage", () => {
  const generic = { title: "Claude Opus 5.6 Is Capable but Troubled", url: "https://example.org/1", provider: "origin" };
  const strong = { ...generic, title: "Claude Opus 5.6 silently deletes research data", url: "https://example.org/2" };
  const other = { ...strong, title: "Orca silently deletes research data", url: "https://example.org/3" };
  const same = { summaryKo: "", summaryEn: "Claude Opus 5.6 reportedly acted silently, deleting research data.", previousUrl: generic.url };
  const choose = (rows: typeof generic[]) => summaryRepresentative(rows, "Claude Opus 5.6", same);
  assert.equal(choose([generic, strong]), strong);
  assert.equal(choose([generic, other]), generic);
  assert.equal(choose([generic, strong, { ...strong, url: other.url }]), generic);
  assert.equal(choose([generic, { ...strong, provider: "exa" }]), generic);
});

test("reuse retains only a still eligible representative and never invents a source", () => {
  const weak = { title: "Unrelated post", domain: "example.org", url: "https://example.org/a", provider: "origin" };
  const keyword = "AI code review agent";
  const reused = { ...copy, previousUrl: weak.url };
  assert.equal(resolveSnapshotSource([weak, alternative], keyword, reused).topSource, alternative);
  assert.equal(resolveSnapshotSource([weak], keyword, reused).topSource, undefined);
  assert.equal(resolveSnapshotSource([], keyword, reused).topSource, undefined);
  const unsafe = { ...alternative, domain: "finance.yahoo.com", url: "https://finance.yahoo.com/a" };
  assert.equal(resolveSnapshotSource([unsafe], keyword, reused).topSource, undefined);
  const social = { ...margo, type: "social" };
  assert.equal(resolveSnapshotSource([social, alternative], keyword, copy).topSource, alternative);
  assert.equal(resolveSnapshotSource([social], keyword, copy).primaryType, "social");
});
