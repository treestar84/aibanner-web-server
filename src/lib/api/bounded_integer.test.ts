import assert from "node:assert/strict";
import test from "node:test";
import { boundedInteger } from "./bounded_integer";

test("API limit은 범위 안의 정수만 SQL로 넘긴다", () => {
  for (const raw of [undefined, null, "", " ", "1x", "1e3", "NaN", "1.3", "9".repeat(1000)]) {
    assert.equal(boundedInteger(raw, 10, 1, 50), 10);
  }
  for (const [value, expected] of [["-50", 1], ["0", 1], [" 12 ", 12], ["100", 50]] as const) {
    assert.equal(boundedInteger(value, 10, 1, 50), expected);
  }
});
