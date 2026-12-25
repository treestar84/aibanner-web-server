import test from "node:test";
import assert from "node:assert/strict";

import type { NormalizedKeyword } from "@/lib/pipeline/keywords";
import {
  buildKeywordPolicyMap,
  calculateKeywordPolicyDelta,
  calculateSearchInterestDelta,
  applySearchInterestDeltas,
  calculateStabilityDelta,
  classifyVersionKind,
  isDevRelease,
  separateDevReleases,
  suppressVersionFamilyDuplicates,
} from "@/lib/pipeline/ranking_policy";
import type { RssItem } from "@/lib/pipeline/rss";

function buildSource(
  overrides: Partial<RssItem> = {}
): RssItem {
  return {
    title: "placeholder",
    link: "https://github.com/example/repo/releases/tag/v1.0.0",
    publishedAt: new Date("2026-03-28T00:00:00.000Z"),
    summary: "",
    sourceDomain: "github.com",
    feedTitle: "GitHub Release: example/repo",
    tier: "P1_CONTEXT",
    lang: "en",
    ...overrides,
  };
}

function buildKeyword(
  keywordId: string,
  keyword: string,
  matchedItems: number[],
  domain = "github.com"
): NormalizedKeyword {
  return {
    keywordId,
    keyword,
    aliases: [],
    candidates: {
      text: keyword,
      count: matchedItems.length,
      domains: new Set([domain]),
      matchedItems: new Set(matchedItems),
      latestAt: new Date("2026-03-28T00:00:00.000Z"),
      tier: "P1_CONTEXT",
      domainBonus: 0,
      authorityOverride: 0,
    },
  };
}

test("classifyVersionKind distinguishes build, patch, minor, and major releases", () => {
  assert.equal(classifyVersionKind("llama.cpp b8555"), "build");
  assert.equal(classifyVersionKind("vercel ai@6.0.141"), "patch");
  assert.equal(classifyVersionKind("Claude Opus 4.6"), "minor");
  assert.equal(classifyVersionKind("Vercel AI 6"), "major");
});

test("policy map prefers repo-derived family keys for GitHub release trains", () => {
  const items = [
    buildSource({
      title: "ggml-org/llama.cpp b8555: release notes",
      link: "https://github.com/ggml-org/llama.cpp/releases/tag/b8555",
      feedTitle: "GitHub Release: ggml-org/llama.cpp",
    }),
  ];
  const keywords = [
    buildKeyword("llama_cpp_b8555", "ggml-org llama.cpp b8555", [0]),
  ];

  const meta = buildKeywordPolicyMap(keywords, items).get("llama_cpp_b8555");
  assert.ok(meta);
  assert.equal(meta?.familyKey, "repo:ggml-org/llama.cpp");
  assert.equal(meta?.versionKind, "build");
});

test("calculateKeywordPolicyDelta penalizes weak patch/build releases and boosts feature events", () => {
  const patchKeyword = buildKeyword(
    "vercel_ai_6_0_141",
    "vercel ai 6.0.141",
    [0]
  );
  const featureKeyword = buildKeyword(
    "gemini_memory_import",
    "Google Gemini Memory Import",
    [1],
    "producthunt.com"
  );
  featureKeyword.candidates.domains = new Set(["producthunt.com", "openai.com"]);

  const metaMap = buildKeywordPolicyMap(
    [patchKeyword, featureKeyword],
    [
      buildSource({
        title: "vercel/ai 6.0.141",
        link: "https://github.com/vercel/ai/releases/tag/6.0.141",
        feedTitle: "GitHub Release: vercel/ai",
      }),
      buildSource({
        title: "Google Gemini Memory Import",
        link: "https://www.producthunt.com/posts/google-gemini-memory-import",
        sourceDomain: "producthunt.com",
        feedTitle: "Product Hunt Top Today",
      }),
    ]
  );

  const weakPatchDelta = calculateKeywordPolicyDelta(
    {
      keyword: patchKeyword,
      score: {
        authority: 0.6,
        engagement: 0.1,
      },
    },
    metaMap.get("vercel_ai_6_0_141")!
  );
  const featureDelta = calculateKeywordPolicyDelta(
    {
      keyword: featureKeyword,
      score: {
        authority: 0.84,
        engagement: 0.55,
      },
    },
    metaMap.get("gemini_memory_import")!
  );

  assert.ok(weakPatchDelta < 0);
  assert.ok(featureDelta > 0);
});

test("suppressVersionFamilyDuplicates keeps feature representatives and removes version siblings", () => {
  const sources = [
    buildSource({
      title: "vercel/ai 6.0.141",
      link: "https://github.com/vercel/ai/releases/tag/6.0.141",
      feedTitle: "GitHub Release: vercel/ai",
    }),
    buildSource({
      title: "vercel/ai-sdk-svelte 4.0.141",
      link: "https://github.com/vercel/ai/releases/tag/ai-sdk-svelte-4.0.141",
      feedTitle: "GitHub Release: vercel/ai",
    }),
    buildSource({
      title: "Vercel AI Memory Import",
      link: "https://github.com/vercel/ai/releases/tag/memory-import",
      feedTitle: "GitHub Release: vercel/ai",
    }),
  ];
  const keywords = [
    buildKeyword("vercel_ai_6_0_141", "vercel ai 6.0.141", [0]),
    buildKeyword("vercel_ai_sdk_svelte_4_0_141", "vercel ai-sdk svelte 4.0.141", [1]),
    buildKeyword("vercel_ai_memory_import", "Vercel AI Memory Import", [2]),
  ];
  const metaMap = buildKeywordPolicyMap(keywords, sources);

  const filtered = suppressVersionFamilyDuplicates(
    [
      { keyword: keywords[0], score: { total: 0.41 } },
      { keyword: keywords[1], score: { total: 0.39 } },
      { keyword: keywords[2], score: { total: 0.44 } },
    ],
    metaMap
  );

  assert.deepEqual(
    filtered.map((item) => item.keyword.keywordId),
    ["vercel_ai_memory_import"]
  );
});

test("calculateStabilityDelta rewards persistent incumbents and penalizes weak new arrivals", () => {
  const incumbent = {
    keyword: buildKeyword("claude_code", "Claude Code", [0], "claude.ai"),
    score: {
      recency: 0.62,
      velocity: 0.31,
      engagement: 0.42,
      authority: 0.84,
    },
    isNew: false,
  };
  const weakNew = {
    keyword: buildKeyword("llama_cpp_b8555", "llama.cpp b8555", [0]),
    score: {
      recency: 0.88,
      velocity: 0.12,
      engagement: 0.08,
      authority: 0.6,
    },
    isNew: true,
  };

  const incumbentDelta = calculateStabilityDelta(incumbent, {
    appearances: 3,
    previousRank: 4,
  });
  const weakNewDelta = calculateStabilityDelta(weakNew, {
    appearances: 0,
    previousRank: null,
  });

  assert.ok(incumbentDelta > 0);
  assert.ok(weakNewDelta < 0);
});

test("calculateSearchInterestDelta treats missing search interest as no signal, not a penalty", () => {
  assert.equal(calculateSearchInterestDelta(undefined), 0);
  assert.equal(calculateSearchInterestDelta(null), 0);
  assert.equal(calculateSearchInterestDelta(Number.NaN), 0);
});

test("calculateSearchInterestDelta scales proportionally and never penalizes", () => {
  assert.equal(calculateSearchInterestDelta(0), 0);
  assert.equal(calculateSearchInterestDelta(0.5), 0.025);
  assert.equal(calculateSearchInterestDelta(1), 0.05);
  assert.ok(calculateSearchInterestDelta(0.8) > calculateSearchInterestDelta(0.3));
});

test("calculateSearchInterestDelta clamps out-of-range ratios to the ±0.05 band", () => {
  // 데이터랩은 0~100 상대 지수라 0~1 스케일을 벗어날 일은 없지만,
  // 잘못된 값이 흘러들어와도 기존 policy/stability delta 크기를 넘지 못하게 막는다.
  assert.equal(calculateSearchInterestDelta(5), 0.05);
  assert.equal(calculateSearchInterestDelta(-3), 0);
});

test("applySearchInterestDeltas reorders on interest and records the applied delta per keyword", () => {
  const items = [
    { keyword: buildKeyword("a", "A", [0]), score: { internal: 0, total: 0.50 } },
    { keyword: buildKeyword("b", "B", [0]), score: { internal: 0, total: 0.48 } },
  ];
  const applied = new Map<string, number>();

  const result = applySearchInterestDeltas(
    items,
    new Map([["B", 1]]),
    applied
  );

  assert.deepEqual(
    result.map((item) => item.keyword.keywordId),
    ["b", "a"],
    "검색 관심도가 높은 B가 0.02 차이를 뒤집고 올라와야 한다"
  );
  assert.equal(applied.get("b"), 0.05);
  assert.equal(applied.get("a"), 0);
  assert.equal(result[0].score.total, 0.53);
  assert.equal(result[0].score.internal, 0.05);
  // 관심도 신호가 없는 A는 점수가 손대지 않은 채 그대로여야 한다
  assert.equal(result[1].score.total, 0.5);
  assert.equal(result[1].score.internal, 0);
});

test("applySearchInterestDeltas with an empty map leaves every score and the order untouched", () => {
  const items = [
    { keyword: buildKeyword("a", "A", [0]), score: { internal: 0.1, total: 0.50 } },
    { keyword: buildKeyword("b", "B", [0]), score: { internal: 0, total: 0.48 } },
    { keyword: buildKeyword("c", "C", [0]), score: { internal: -0.2, total: 0.31 } },
  ];
  const applied = new Map<string, number>();

  const result = applySearchInterestDeltas(items, new Map(), applied);

  assert.deepEqual(
    result.map((item) => item.keyword.keywordId),
    ["a", "b", "c"],
    "getSearchInterest가 실패해 빈 맵이 오면 기존 랭킹이 그대로 유지되어야 한다"
  );
  assert.deepEqual(
    result.map((item) => item.score.total),
    [0.5, 0.48, 0.31]
  );
  assert.deepEqual(
    result.map((item) => item.score.internal),
    [0.1, 0, -0.2],
    "delta 0은 기존 internal 누적값을 건드리지 않아야 한다"
  );
  assert.deepEqual([...applied.values()], [0, 0, 0]);
});

test("applySearchInterestDeltas matches by keyword surface, matching what getSearchInterest was asked for", () => {
  const items = [
    { keyword: buildKeyword("claude_code", "Claude Code", [0]), score: { internal: 0, total: 0.4 } },
  ];

  const result = applySearchInterestDeltas(
    items,
    new Map([["claude_code", 1]]),
    new Map()
  );

  assert.equal(
    result[0].score.total,
    0.4,
    "맵 키는 keywordId가 아니라 데이터랩에 실제로 보낸 표면형이어야 한다"
  );
});

test("isDevRelease groups pre-releases and routine GitHub versions only", () => {
  const items = [
    buildSource({ title: "ggml-org/llama.cpp b13683 (pre-release): b13683" }),
    buildSource({ title: "vercel/ai ai@7.1.20: ai@7.1.20" }),
    buildSource({ title: "huggingface/transformers v5.0.0: Release v5" }),
    buildSource({ title: "vllm-project/vllm v5.0.0rc1 (pre-release): v5.0.0rc1" }),
    buildSource({
      title: "Hy4.1 flash is available",
      link: "https://openrouter.ai/tencent/hy4.1-flash",
      feedTitle: "OpenRouter",
      sourceDomain: "openrouter.ai",
    }),
    buildSource({
      title: "Someone patched 2.1.20",
      link: "https://github.com/example/repo",
      feedTitle: "GitHub",
    }),
  ];
  const check = (keyword: string, matched: number[]) =>
    isDevRelease(buildKeyword(keyword, keyword, matched), items);

  assert.equal(check("ggml-org llama.cpp b13683", [0]), true);
  assert.equal(check("Vercel AI 7.1.20", [1]), true);
  assert.equal(check("vLLM v5.0.0rc1", [3]), true);
  // 정식 큰 버전, GitHub 배포가 아닌 소식, 버전 이름이 없는 화제는 순위에 남는다.
  assert.equal(check("Transformers v5.0.0", [2]), false);
  assert.equal(check("Transformers 5.0", [2]), false);
  assert.equal(check("Tencent Hy4.1 flash", [4]), false);
  assert.equal(check("Repo 2.1.20", [5]), false);
  assert.equal(check("llama.cpp", [0]), false);
});

test("the 24 December list starts with Tencent Hy4.1 flash once dev releases are grouped", () => {
  const items = [
    buildSource({ title: "ggml-org/llama.cpp b13683 (pre-release): b13683" }),
    buildSource({ title: "ollama/ollama v0.40.26-rc1 (pre-release): v0.40.26" }),
    buildSource({
      title: "Tencent: Hy4.1 flash",
      link: "https://openrouter.ai/tencent/hy4.1-flash",
      feedTitle: "OpenRouter",
      sourceDomain: "openrouter.ai",
    }),
  ];
  const order = [
    { keyword: buildKeyword("llama", "ggml-org llama.cpp b13683", [0]) },
    { keyword: buildKeyword("ollama", "ollama v0.40.26-rc1", [1]) },
    { keyword: buildKeyword("hy", "Tencent Hy4.1 flash", [2], "openrouter.ai") },
  ];

  const { ranked, devReleases } = separateDevReleases(order, items, () => false);
  assert.deepEqual(ranked.map((item) => item.keyword.keywordId), ["hy"]);
  assert.deepEqual(devReleases.map((item) => item.keyword.keywordId), ["llama", "ollama"]);

  const pinned = separateDevReleases(
    order,
    items,
    (item) => item.keyword.keywordId === "ollama"
  );
  assert.deepEqual(pinned.ranked.map((item) => item.keyword.keywordId), ["ollama", "hy"]);
});
