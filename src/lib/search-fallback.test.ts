import test from "node:test";
import assert from "node:assert/strict";
import {
  guardedSearch,
  searchCacheKey,
  SearchUnavailable,
  type SearchGuardStore,
} from "./search-fallback";

function fixture() {
  let cached: { payload: unknown; ageSeconds: number } | null = null;
  let locked = false;
  let reservations = 0;
  let allowed = true;
  const store: SearchGuardStore = {
    read: async () => cached,
    write: async (_, payload) => {
      cached = { payload, ageSeconds: 0 };
    },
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
    stale: () => {
      cached = { payload: "old", ageSeconds: 4000 };
    },
    deny: () => {
      allowed = false;
    },
    reservations: () => reservations,
  };
}
test("search key normalizes case, unicode and spaces but separates locale/limit", () => {
  assert.equal(
    searchCacheKey("  ＡＩ  news ", "ko", 10),
    searchCacheKey("ai news", "ko", 10),
  );
  assert.notEqual(
    searchCacheKey("ai", "ko", 10),
    searchCacheKey("ai", "en", 10),
  );
});
test("simultaneous cache misses reserve one paid job and subsequent requests reuse it", async () => {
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
  assert.deepEqual(
    await guardedSearch(
      "key",
      async () => {
        throw Error("must not call");
      },
      f.store,
    ),
    { payload: "fresh", stale: false },
  );
});
test("exhausted budget returns stale content, or honest 429 when no cached result", async () => {
  const f = fixture();
  f.deny();
  await assert.rejects(
    guardedSearch("x", async () => "bad", f.store),
    (e) => e instanceof SearchUnavailable && e.status === 429,
  );
  f.stale();
  assert.deepEqual(await guardedSearch("x", async () => "bad", f.store), {
    payload: "old",
    stale: true,
  });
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
    (await guardedSearch("x", async () => "recovered", f.store)).payload,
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
        read: async () => {
          throw Error("DB down");
        },
      },
    ),
    (e) => e instanceof SearchUnavailable && e.status === 503,
  );
});
