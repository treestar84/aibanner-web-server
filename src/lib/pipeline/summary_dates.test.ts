import assert from "node:assert/strict";
import test from "node:test";
import { summaryDatesSupported as ok } from "./summary_dates";

test("calendar days match between Korean, month-first and day-first English, and numeric sources", () => {
  for (const source of [
    "January 2, 2027", "Jan. 2nd 2027", "2 January 2027", "2nd Jan. 2027",
    "2027-01-02", "2027/1/02", "2027.01.02", "2027년 1월 2일부터",
  ]) {
    assert.ok(ok("2027년 1월 2일", "on January 2", source), source);
    assert.ok(ok("1월 2일", "on 2 Jan 2027", source), source);
    assert.ok(!ok("1월 2일", "on 2 January 2026", source), source);
    assert.ok(!ok("1월 3일", "on Jan. 2nd", source), source);
  }
});

test("a missing year or a second, unrelated date cannot complete a claim", () => {
  assert.ok(!ok("2027년 1월 2일", "", "Update on January 2. Forecast for 2027."));
  assert.ok(!ok("", "on 2 October and 5 October", "October 2, 2026. Also 5 projects."));
  assert.ok(!ok("", "on February 29, 2027", "2027-02-29"));
  assert.ok(!ok("2월 30일", "", "2월 30일"));
  assert.ok(ok("2월 29일", "", "Released on 2028-02-29"));
  assert.ok(ok("9월 30일", "on September 30", "on 30 Sept. 2026"));
});

test("version strings and changes in counts need no calendar date", () => {
  assert.ok(ok("v2027.1.2에서 2일간 14개", "Widget 3.2.1 adds 3 formats", "Widget"));
  assert.ok(ok("GPT-5.3", "upgrade from v2027.1.1 to v2027.1.2", ""));
});
