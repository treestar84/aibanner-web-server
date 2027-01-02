import assert from "node:assert/strict";
import test from "node:test";
import { apiFailureKind } from "./api-failure";

test("API logging classifies only known error names without echoing arbitrary values", () => {
  const named = (name: string) => Object.assign(new Error("untrusted input"), {name});
  for (const value of [null, "private", {}, named("private"), new TypeError("private"),
    Object.defineProperty(new Error(), "name", { get() { throw new Error("no name"); } })]) {
    assert.equal(apiFailureKind(value), "internal");
  }
  assert.equal(apiFailureKind(named("NeonDbError")), "database");
  assert.equal(apiFailureKind(named("ZodError")), "validation");
  assert.equal(apiFailureKind(named("AbortError")), "timeout");
  assert.equal(apiFailureKind(named("TimeoutError")), "timeout");
});
