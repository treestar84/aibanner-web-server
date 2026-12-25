import assert from "node:assert/strict";
import test from "node:test";

import type { EventContext } from "./event_context";
import { FULL_SEARCH, NO_SEARCH, type SearchPlan } from "./search_budget";
import { collectSources, mergeOriginSources, type TavilySource } from "./tavily";

/** 유료 검색을 모두 대체 검색(Exa)으로 보내 요청 수를 센다. 네이버와 AI 키는 비워 둔다. */
async function countSearches(plan: SearchPlan) {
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
    await collectSources("Widget 3", undefined, { plan, useTavily: false });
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
