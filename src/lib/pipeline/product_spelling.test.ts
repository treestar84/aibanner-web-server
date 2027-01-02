import assert from "node:assert/strict";
import test from "node:test";
import { withReviewedSpellings } from "./product_spelling";

const original = "Misty Studio Desktop";
const correct = "Msty Studio Desktop";
function story() {
  return {
    keyword: {
      keyword_id: "misty_studio_desktop", rank: 2, score: 123,
      keyword: original, keyword_en: original, keyword_ko: original,
      summary_short: "도구가 Msty Studio Desktop의 기능에 연결됩니다.",
      summary_short_en: "The tool connects to Msty Studio Desktop.",
      top_source_title: "Administration for Msty Studio Desktop." as string | null,
    },
    sources: [{ title: "Administration for Msty Studio Desktop.", snippet: "" }],
    aliases: [original],
  };
}

test("확인된 제품명만 한영 표시명에 쓰고 기존 기록과 순위, 별칭, 요약을 보존한다", () => {
  const input = story();
  const before = structuredClone(input);
  const result = withReviewedSpellings([input], new Set());
  assert.deepEqual(input, before);
  assert.deepEqual(result, [{ ...before, keyword: {
    ...before.keyword, keyword_ko: correct, keyword_en: correct,
  } }]);
  assert.deepEqual(withReviewedSpellings(result, new Set()), result);
});

test("부분 일치, 상충하는 출처, 없는 근거, 별도 번역, 검토하지 않은 이름은 보정하지 않는다", () => {
  for (const patch of [
    { keyword_en: "Another name" }, { keyword_ko: "별도 번역" },
    { top_source_title: null }, { top_source_title: "Msty Studio DesktopPro" },
    { summary_short_en: "Msty" }, { summary_short: "" },
    { summary_short: "Misty Studio Desktop과 Msty Studio Desktop의 차이" },
    { keyword: "Mysty Studio Desktop", keyword_en: "Mysty Studio Desktop", keyword_ko: "Mysty Studio Desktop" },
  ]) {
    const input = story();
    Object.assign(input.keyword, patch);
    assert.equal(withReviewedSpellings([input], new Set())[0], input);
  }
  const input = story();
  input.sources.push({title:"Two distinct products",snippet:"MISTY STUDIO DESKTOP"});
  assert.equal(withReviewedSpellings([input], new Set())[0], input);
});

test("수동·보호 대상과 같은 회차의 다른 제품 이름은 건드리지 않는다", () => {
  const input = story();
  assert.equal(withReviewedSpellings([input], new Set([2]))[0], input);
  const other = story();
  Object.assign(other.keyword, { keyword_id: "another", rank: 1, keyword_en: correct.toLowerCase() });
  for (const rows of [[input,other],[other,input]]) assert.deepEqual(withReviewedSpellings(rows, new Set()), rows);
});
