import assert from "node:assert/strict";
import test from "node:test";
import type { ReviewEntry } from "./lead_review";
import { quantities, reviewNumbers } from "./numeric_review";

test("units and languages are retained without mixing currencies, multipliers or builds", () => {
  assert.deepEqual(quantities("월 1,000원, 2.5배, 42.8퍼센트, 64 GB, 9달러"),
    quantities("₩1000, 2.5×, 42.8%, 64GB, $9"));
  assert.notDeepEqual(quantities("$9"), quantities("₩9"));
  assert.notDeepEqual(quantities("$9 million"), quantities("$9"));
  assert.notDeepEqual(quantities("9만 원"), quantities("9원"));
  assert.notDeepEqual(quantities("64GB"), quantities("64Gb"));
  assert.notDeepEqual(quantities("64gb"), quantities("64GiB"));
  assert.notDeepEqual(quantities("2x"), quantities("2%"));
  assert.equal(quantities("Opus 5.5, SDK v4.1-rc.1, 2026-12-30, b13844").size, 0);
});

test("missing numbers and bilingual differences are review signals without article data", () => {
  const url = "https://example.org/report";
  const keyword = { rank: 3, keyword: "Model", top_source_url: url, summary_short: "모델은 64GB가 필요합니다.",
    summary_short_en: "The model needs 64GB or 200 GB." };
  const lead = { url, provider: "origin", type: "news" as const, title: "Private article",
    snippet: "Use 64 GB.", domain: "example.org", published_at_utc: null };
  const other = { ...lead, url: url + "-2", snippet: "A 200GB model" };
  const inputs: ReviewEntry[] = [
    { keyword, sources: [lead, other] },
    { keyword: { ...keyword, rank: 7 }, sources: [lead, { ...other, domain: "report.koraia.org" }] },
    { keyword: { ...keyword, rank: 9, summary_short_en: "Requires 64GB." }, sources: [lead] },
  ];
  const before = structuredClone(inputs);
  assert.deepEqual(reviewNumbers(inputs), {
    checked: 3, quantified: 3, languageDifferences: [3, 7], missingFromLead: [3, 7], missingFromAll: [7],
  });
  assert.deepEqual(inputs, before);
});
