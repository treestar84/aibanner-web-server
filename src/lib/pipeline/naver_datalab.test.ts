import test from "node:test";
import assert from "node:assert/strict";

import {
  DATALAB_KEYWORDS_PER_REQUEST,
  getSearchInterest,
  resolveDatalabConfig,
  startOfKstDay,
  type DatalabDeps,
  type DatalabFetch,
  type KeywordSearchInterestRow,
} from "@/lib/pipeline/naver_datalab";

interface RecordedRequest {
  url: string;
  body: {
    startDate: string;
    endDate: string;
    timeUnit: string;
    keywordGroups: { groupName: string; keywords: string[] }[];
  };
  headers: Record<string, string>;
}

function jsonResponse(payload: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  };
}

function datalabPayload(
  groups: { title: string; points: { period: string; ratio: number | string }[] }[]
) {
  return {
    startDate: "2026-08-10",
    endDate: "2026-09-09",
    timeUnit: "date",
    results: groups.map((group) => ({
      title: group.title,
      keywords: [group.title],
      data: group.points,
    })),
  };
}

function buildHarness(
  overrides: Partial<DatalabDeps> = {},
  responder?: (req: RecordedRequest) => ReturnType<typeof jsonResponse>
) {
  const requests: RecordedRequest[] = [];
  const saved: KeywordSearchInterestRow[][] = [];

  const fetchImpl: DatalabFetch = async (url, init) => {
    const req: RecordedRequest = {
      url: String(url),
      body: JSON.parse(String(init.body)),
      headers: init.headers as Record<string, string>,
    };
    requests.push(req);
    if (responder) return responder(req);
    return jsonResponse(
      datalabPayload(
        req.body.keywordGroups.map((group) => ({
          title: group.groupName,
          points: [{ period: "2026-09-09", ratio: 50 }],
        }))
      )
    );
  };

  const deps: Partial<DatalabDeps> = {
    config: {
      enabled: true,
      applyRanking: false,
      clientId: "test-id",
      clientSecret: "test-secret",
      historyDays: 30,
      candidateLimit: 20,
    },
    now: () => new Date("2026-09-09T04:00:00.000Z"),
    fetchImpl,
    loadCachedRatios: async () => new Map<string, number>(),
    saveRatios: async (rows) => {
      saved.push(rows);
    },
    ...overrides,
  };

  return { deps, requests, saved };
}

test("startOfKstDay returns the KST midnight instant for the given moment", () => {
  // 2026-09-09T04:00Z == 2026-09-09 13:00 KST -> KST 자정은 2026-09-08T15:00Z
  assert.equal(
    startOfKstDay(new Date("2026-09-09T04:00:00.000Z")).toISOString(),
    "2026-09-08T15:00:00.000Z"
  );
  // 2026-09-09T00:30Z == 2026-09-09 09:30 KST -> 같은 KST 날짜
  assert.equal(
    startOfKstDay(new Date("2026-09-09T00:30:00.000Z")).toISOString(),
    "2026-09-08T15:00:00.000Z"
  );
  // 2026-09-08T14:00Z == 2026-09-08 23:00 KST -> 전날 자정
  assert.equal(
    startOfKstDay(new Date("2026-09-08T14:00:00.000Z")).toISOString(),
    "2026-09-07T15:00:00.000Z"
  );
});

test("keywords already fetched today come from the DB cache without any API call", async () => {
  const { deps, requests, saved } = buildHarness({
    loadCachedRatios: async (keywords, fetchedSince) => {
      assert.deepEqual(keywords, ["Claude Code", "Gemini"]);
      assert.equal(fetchedSince.toISOString(), "2026-09-08T15:00:00.000Z");
      return new Map([
        ["Claude Code", 80],
        ["Gemini", 40],
      ]);
    },
  });

  const result = await getSearchInterest(["Claude Code", "Gemini"], deps);

  assert.equal(requests.length, 0, "cache hit must not call the datalab API");
  assert.equal(saved.length, 0, "cache hit must not re-upsert rows");
  assert.equal(result.get("Claude Code"), 0.8);
  assert.equal(result.get("Gemini"), 0.4);
});

test("cache misses are split into chunks of at most five keyword groups", async () => {
  const keywords = Array.from({ length: 12 }, (_, i) => `keyword-${i}`);
  const { deps, requests } = buildHarness();

  const result = await getSearchInterest(keywords, deps);

  assert.equal(DATALAB_KEYWORDS_PER_REQUEST, 5);
  assert.equal(requests.length, 3, "12 keywords -> ceil(12/5) = 3 requests");
  assert.deepEqual(
    requests.map((req) => req.body.keywordGroups.length),
    [5, 5, 2]
  );
  for (const req of requests) {
    assert.equal(req.url, "https://openapi.naver.com/v1/datalab/search");
    assert.equal(req.body.timeUnit, "date");
    assert.equal(req.headers["X-Naver-Client-Id"], "test-id");
    assert.equal(req.headers["X-Naver-Client-Secret"], "test-secret");
    for (const group of req.body.keywordGroups) {
      assert.deepEqual(group.keywords, [group.groupName]);
    }
  }
  assert.equal(result.size, 12);
});

test("the requested window spans historyDays back from today in KST", async () => {
  const { deps, requests } = buildHarness();

  await getSearchInterest(["Claude Code"], deps);

  assert.equal(requests[0].body.endDate, "2026-09-09");
  assert.equal(requests[0].body.startDate, "2026-08-10");
});

test("a failed second chunk discards earlier signals and skips further requests", async () => {
  const keywords = Array.from({ length: 11 }, (_, i) => `keyword-${i}`);
  const { deps, requests, saved } = buildHarness({}, (req) => {
    if (req.body.keywordGroups[0].groupName === "keyword-5") return jsonResponse({}, false);
    return jsonResponse(datalabPayload(req.body.keywordGroups.map((group) => ({
      title: group.groupName, points: [{ period: "2026-09-09", ratio: 25 }],
    }))));
  });
  assert.equal((await getSearchInterest(keywords, deps)).size, 0);
  assert.equal(requests.length, 2);
  assert.equal(saved.length, 0);
});

test("an incomplete payload does not produce a partial ranking signal", async () => {
  const { deps, saved } = buildHarness({}, () => jsonResponse(datalabPayload([
    { title: "Claude Code", points: [{ period: "2026-09-09", ratio: 25 }] },
  ])));
  assert.equal((await getSearchInterest(["Claude Code", "Gemini"], deps)).size, 0);
  assert.equal(saved.length, 0);
});

test("a stalled response body cannot hold the pipeline past its deadline", async () => {
  const controller = new AbortController();
  const { deps, saved } = buildHarness({
    deadline: () => controller.signal,
    fetchImpl: async () => ({
      ok: true,
      json: () => {
        queueMicrotask(() => controller.abort());
        return new Promise(() => {});
      },
    }),
  });
  assert.equal((await getSearchInterest(["Claude Code"], deps)).size, 0);
  assert.equal(saved.length, 0);
});

test("a DB cache read failure skips the provider lookup", async () => {
  const { deps, requests } = buildHarness({
    loadCachedRatios: async () => {
      throw new Error("db unreachable");
    },
  });

  const result = await getSearchInterest(["Claude Code"], deps);

  assert.equal(requests.length, 0);
  assert.equal(result.size, 0);
});

test("a DB upsert failure discards the unpersisted signal", async () => {
  const { deps } = buildHarness({
    saveRatios: async () => {
      throw new Error("db write failed");
    },
  });

  const result = await getSearchInterest(["Claude Code"], deps);

  assert.equal(result.size, 0);
});

test("every returned date point is upserted so history accumulates for free", async () => {
  const { deps, saved } = buildHarness({}, (req) =>
    jsonResponse(
      datalabPayload(
        req.body.keywordGroups.map((group) => ({
          title: group.groupName,
          points: [
            { period: "2026-09-07", ratio: 12.5 },
            { period: "2026-09-08", ratio: 61 },
            { period: "2026-09-09", ratio: 100 },
          ],
        }))
      )
    )
  );

  await getSearchInterest(["Claude Code"], deps);

  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], [
    { keywordText: "Claude Code", interestDate: "2026-09-07", ratio: 12.5 },
    { keywordText: "Claude Code", interestDate: "2026-09-08", ratio: 61 },
    { keywordText: "Claude Code", interestDate: "2026-09-09", ratio: 100 },
  ]);
});

test("the returned ratio is the most recent non-zero point, scaled to 0~1", async () => {
  const { deps } = buildHarness({}, (req) =>
    jsonResponse(
      datalabPayload(
        req.body.keywordGroups.map((group) => ({
          title: group.groupName,
          points: [
            { period: "2026-09-07", ratio: 100 },
            { period: "2026-09-08", ratio: 40 },
            // 최신 날짜가 0이면 "아직 집계 안 된 날"일 수 있어 직전 값을 쓴다
            { period: "2026-09-09", ratio: 0 },
          ],
        }))
      )
    )
  );

  const result = await getSearchInterest(["Claude Code"], deps);

  assert.equal(result.get("Claude Code"), 0.4);
});

test("a keyword whose response carries no usable point is omitted entirely", async () => {
  const { deps } = buildHarness({}, () =>
    jsonResponse(datalabPayload([{ title: "Claude Code", points: [] }]))
  );

  const result = await getSearchInterest(["Claude Code"], deps);

  assert.equal(result.has("Claude Code"), false);
});

test("duplicate and blank candidate keywords are normalized away before any call", async () => {
  const { deps, requests } = buildHarness();

  const result = await getSearchInterest(
    ["Claude Code", "Claude Code", "  ", ""],
    deps
  );

  assert.equal(requests.length, 1);
  assert.deepEqual(
    requests[0].body.keywordGroups.map((group) => group.groupName),
    ["Claude Code"]
  );
  assert.equal(result.size, 1);
});

test("an empty candidate list short-circuits before touching the DB or the API", async () => {
  let cacheCalls = 0;
  const { deps, requests } = buildHarness({
    loadCachedRatios: async () => {
      cacheCalls += 1;
      return new Map();
    },
  });

  const result = await getSearchInterest([], deps);

  assert.equal(result.size, 0);
  assert.equal(cacheCalls, 0);
  assert.equal(requests.length, 0);
});

test("the feature is fully off when disabled or when credentials are missing", async () => {
  for (const configOverride of [
    { enabled: false },
    { clientId: "" },
    { clientSecret: "" },
  ]) {
    const { deps, requests } = buildHarness();
    const result = await getSearchInterest(["Claude Code"], {
      ...deps,
      config: { ...deps.config!, ...configOverride },
    });
    assert.equal(result.size, 0);
    assert.equal(requests.length, 0);
  }
});

test("resolveDatalabConfig applies the documented defaults and env overrides", () => {
  const defaults = resolveDatalabConfig({
    NAVER_CLIENT_ID: "id",
    NAVER_CLIENT_SECRET: "secret",
  });
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.applyRanking, false);
  assert.equal(defaults.historyDays, 30);
  assert.equal(defaults.candidateLimit, 20);

  const overridden = resolveDatalabConfig({
    NAVER_CLIENT_ID: "id",
    NAVER_CLIENT_SECRET: "secret",
    NAVER_DATALAB_ENABLED: "true",
    NAVER_DATALAB_APPLY_RANKING: "1",
    NAVER_DATALAB_HISTORY_DAYS: "7",
    NAVER_DATALAB_CANDIDATE_LIMIT: "5",
  });
  assert.equal(overridden.enabled, true);
  assert.equal(overridden.applyRanking, true);
  assert.equal(overridden.historyDays, 7);
  assert.equal(overridden.candidateLimit, 5);
});


test("old peaks are not ranking inputs and decimal strings match the API response contract", async () => {
  const { deps, saved } = buildHarness({}, () => jsonResponse(datalabPayload([
    { title: "stale", points: [{ period: "2026-08-31", ratio: 100 }] },
    { title: "fresh", points: [{ period: "2026-09-08", ratio: "42.5" }] },
  ])));
  const result = await getSearchInterest(["stale", "fresh"], deps);
  assert.deepEqual([...result], [["fresh", 0.425]]);
  assert.equal(saved[0].length, 2);
});
