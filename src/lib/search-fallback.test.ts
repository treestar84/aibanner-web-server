import test from "node:test";
import assert from "node:assert/strict";
import {
  guardedSearch,
  searchLeaseKey,
  SearchUnavailable,
  type SearchGuardStore,
} from "./search-fallback";

function fixture() {
  let locked = false;
  let reservations = 0;
  let allowed = true;
  const store: SearchGuardStore = {
    lock: async () => {
      if (locked) return null;
      locked = true;
      return "owner";
    },
    unlock: async () => {
      locked = false;
    },
    reserve: async () => {
      reservations++;
      return allowed;
    },
  };
  return {
    store,
    deny: () => {
      allowed = false;
    },
    reservations: () => reservations,
  };
}
test("search key normalizes case, unicode and spaces but separates locale/limit", () => {
  assert.equal(
    searchLeaseKey("  ＡＩ  news ", "ko", 10),
    searchLeaseKey("ai news", "ko", 10),
  );
  assert.notEqual(
    searchLeaseKey("ai", "ko", 10),
    searchLeaseKey("ai", "en", 10),
  );
});
test("simultaneous requests reserve only one paid job and then release the lease", async () => {
  const f = fixture();
  let calls = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      guardedSearch(
        "key",
        async () => {
          calls++;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return "fresh";
        },
        f.store,
      ),
    ),
  );
  assert.equal(calls, 1);
  assert.equal(f.reservations(), 1);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await guardedSearch("key", async () => "next", f.store), "next");
  assert.equal(f.reservations(), 2);
});
test("exhausted budget returns 429 without running the provider", async () => {
  const f = fixture();
  f.deny();
  await assert.rejects(
    guardedSearch("x", async () => assert.fail("paid provider"), f.store),
    (e) => e instanceof SearchUnavailable && e.status === 429,
  );
});
test("DB guard outage never calls paid provider and failure releases a lease", async () => {
  const f = fixture();
  await assert.rejects(
    guardedSearch(
      "x",
      async () => {
        throw Error("provider down");
      },
      f.store,
    ),
    SearchUnavailable,
  );
  assert.equal(
    await guardedSearch("x", async () => "recovered", f.store),
    "recovered",
  );
  await assert.rejects(
    guardedSearch(
      "x",
      async () => {
        assert.fail("paid provider");
      },
      {
        ...f.store,
        lock: async () => {
          throw Error("DB down");
        },
      },
    ),
    (e) => e instanceof SearchUnavailable && e.status === 503,
  );
});
