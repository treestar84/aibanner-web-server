import type { RssItem } from "./rss";
import { buildDynamicQuery } from "./dynamic_query";
import { collectParts, type SourceReport } from "./source_report";

interface HnHit {
  objectID: string;
  title: string;
  url?: string;
  created_at_i: number;
  points?: number;
  num_comments?: number;
}

interface HnResponse {
  hits: HnHit[];
}

function mapHit(h: HnHit, tier: RssItem["tier"], feedTitle: string): RssItem {
  return {
    title: h.title,
    link: h.url!,
    publishedAt: new Date(h.created_at_i * 1000),
    summary: "",
    sourceDomain: new URL(h.url!).hostname.replace(/^www\./, ""),
    feedTitle,
    tier,
    lang: "en",
    engagement:
      h.points != null || h.num_comments != null
        ? { score: h.points ?? 0, comments: h.num_comments ?? 0 }
        : undefined,
  };
}

async function searchHn(path: string): Promise<HnHit[]> {
  const res = await fetch(`https://hn.algolia.com/api/v1/${path}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as HnResponse).hits.filter((hit) => hit.url && hit.title);
}

export async function collectHnItems(windowHours = 72): Promise<SourceReport> {
  const since = Math.floor(Date.now() / 1000 - windowHours * 3600);
  // 같은 글이 겹치면 앞에 적은 쪽을 쓴다. 첫 화면에 오른 글의 등급이 더 높다.
  return collectParts([
    {
      name: "front page",
      collect: async () =>
        (await searchHn("search?tags=front_page&hitsPerPage=30"))
          .map((hit) => mapHit(hit, "P1_CONTEXT", "HackerNews FrontPage")),
    },
    {
      name: "Show HN",
      collect: async () =>
        (await searchHn(`search_by_date?tags=show_hn&numericFilters=created_at_i>${since},points>=30&hitsPerPage=20`))
          .map((hit) => mapHit(hit, "COMMUNITY", "Show HN (AI/Dev)")),
    },
    {
      name: "search",
      collect: async () => {
        const query = encodeURIComponent(await buildDynamicQuery());
        return (await searchHn(
          `search_by_date?query=${query}&tags=story&numericFilters=created_at_i>${since}&hitsPerPage=100`
        )).map((hit) => mapHit(hit, "COMMUNITY", "HackerNews"));
      },
    },
  ]);
}
