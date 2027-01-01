import test from "node:test";
import assert from "node:assert/strict";
import { editionSummary, editionTags } from "./edition-copy";

test("preserve lightweight rows and distinguish English text from a Korean mirror", () => {
  const source = {summary_short: "AI 소식", summary_short_en: "AI 소식"};
  assert.equal(editionSummary(source, true), "English summary unavailable.");
  assert.equal(editionSummary(source, false), source.summary_short);
  assert.equal(editionSummary({summary_short:"",summary_short_en:""}, true), "");
  assert.equal(editionSummary({...source,summary_short_en:"News from Seoul (서울)."}, true), "News from Seoul (서울).");
});

test("missing English tags and malformed optional arrays are never replaced by Korean data", () => {
  const both = {bullets_ko:'["#소식"]',bullets_en:'["#AI",null,12,"#소식"]'};
  assert.deepEqual(editionTags(both, true), ["#AI"]);
  assert.deepEqual(editionTags(both, false), ["#소식"]);
  for (const value of ["", "not JSON", "null", "{}", "1"]) {
    assert.deepEqual(editionTags({...both,bullets_en:value}, true), []);
  }
});
