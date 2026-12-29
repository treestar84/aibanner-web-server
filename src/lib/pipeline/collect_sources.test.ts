import assert from "node:assert/strict";
import test from "node:test";

import type { EventContext } from "./event_context";
import { FULL_SEARCH, NO_SEARCH, type SearchPlan } from "./search_budget";
import { collectSources, mergeOriginSources, type TavilySource } from "./tavily";

/** Tavily 키는 비우고 Exa 전송 직전 요청만 센다. */
async function countSearches(plan: SearchPlan, fallback?: { exaPlan: SearchPlan }) {
  const names = ["TAVILY_API_KEY", "TAVILY_API_KEYS", "NAVER_CLIENT_ID", "NAVER_CLIENT_SECRET"] as const;
  const saved = Object.fromEntries([...names, "EXA_API_KEY"].map((name) => [name, process.env[name]]));
  const originalFetch = global.fetch;
  for (const name of names) delete process.env[name];
  process.env.EXA_API_KEY = "unit-test-key";
  const bodies: Array<{ includeDomains?: string[] }> = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.match(String(input), /api\.exa\.ai/);
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ results: [] }));
  }) as typeof fetch;
  try {
    await collectSources("Widget 3", undefined, { plan, reserveExa: async () => true, ...fallback });
    return bodies;
  } finally {
    global.fetch = originalFetch;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("소식 하나에 유료 검색은 많아야 두 번이다", async () => {
  const full = await countSearches(FULL_SEARCH);
  assert.equal(full.length, 2);
  assert.equal(full.filter((body) => body.includeDomains?.includes("reddit.com")).length, 1);
  assert.equal((await countSearches({ broad: true, community: false })).length, 1);
  assert.equal((await countSearches(NO_SEARCH)).length, 0);
});

test("Tavily를 쓸 수 없으면 미리 배정한 검색만 Exa에 요청한다", async () => {
  assert.equal((await countSearches(FULL_SEARCH, { exaPlan: NO_SEARCH })).length, 0);
  const broad = await countSearches(FULL_SEARCH, { exaPlan: { broad: true, community: false } });
  assert.equal(broad.length, 1);
  assert.equal(broad[0].includeDomains, undefined);
  const community = await countSearches(FULL_SEARCH, { exaPlan: { broad: false, community: true } });
  assert.equal(community.length, 1);
  assert.ok(community[0].includeDomains?.includes("reddit.com"));
  assert.equal((await countSearches(NO_SEARCH, { exaPlan: FULL_SEARCH })).length, 0);
});

test("다시 쓰는 소식은 새 기사를 앞에 더하고 겹친 주소는 한 번만 넣는다", () => {
  const stored: TavilySource = {
    title: "예전 기사", url: "https://a.com/1", domain: "a.com", snippet: "", imageUrl: null, publishedAt: null,
    type: "news", provider: "origin",
  };
  const article = (url: string, title: string) => ({
    title, url, domain: "b.com", snippet: "", excerpt: "긴 발췌", publishedAt: null, tier: "P1_CONTEXT",
  });
  const context = { keyword: "Widget 3", aliases: [], articles: [article("https://b.com/2", "새 기사"), article("https://a.com/1", "예전 기사")] } as unknown as EventContext;
  const { news } = mergeOriginSources(context, [stored]);
  assert.deepEqual(news.map(({ url }) => url), ["https://b.com/2", "https://a.com/1"]);
  assert.equal(news[0].excerpt, "긴 발췌");
});
