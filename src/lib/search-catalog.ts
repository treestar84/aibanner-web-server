import type { Keyword, Source } from "@/lib/db/queries";
import { classifySourceCategory } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";

type Language = "ko" | "en";
export type CatalogRecord = {
  snapshotId: string;
  keyword: Keyword | null;
  sources: Source[];
};

export function literalSearchPattern(query: string): string {
  return "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
}

export function createCatalogSearchHandler(
  isEnabled: () => boolean,
  load: (query: string) => Promise<CatalogRecord | null>,
) {
  return async function GET(req: Request): Promise<Response> {
    const headers = { "Cache-Control": "private, no-store" };
    const unavailable = () => Response.json(
      { error: "Search temporarily unavailable" },
      { status: 503, headers: { ...headers, "Retry-After": "60" } },
    );
    if (!isEnabled()) return unavailable();

    const params = new URL(req.url).searchParams;
    const query = (params.get("q") ?? "").trim().replace(/\s+/g, " ");
    const lang = params.get("lang") ?? "ko";
    const limit = Number(params.get("limit") ?? "10");
    if (!query || query.length > 120 || (lang !== "ko" && lang !== "en") ||
        !Number.isInteger(limit) || limit < 1 || limit > 10) {
      return Response.json({ error: "Invalid search parameters" }, { status: 400, headers });
    }

    try {
      const result = await load(query);
      if (!result) return unavailable();
      if (!result.keyword) {
        return Response.json({ status: "empty", snapshotId: result.snapshotId }, { headers });
      }
      return Response.json(toPayload(result.keyword, result, lang, limit), { headers });
    } catch {
      // Search terms and database errors can contain user input.
      console.warn("[search/catalog] stored lookup unavailable");
      return unavailable();
    }
  };
}

function toPayload(keyword: Keyword, record: CatalogRecord, lang: Language, limit: number) {
  const groups: Record<"news" | "social" | "data", Source[]> = { news: [], social: [], data: [] };
  for (const source of record.sources) groups[classifySourceCategory(source)].push(source);
  const sources = (["news", "social", "data"] as const)
    .filter((type) => groups[type].length > 0)
    .map((type) => ({
      type,
      items: groups[type].slice(0, limit).map((source) => ({
        title: (lang === "en" ? source.title_en : source.title_ko) || source.title,
        url: source.url,
        source: source.domain,
        publishedAt: source.published_at_utc,
        snippet: lang === "ko" ? source.snippet ?? "" : "",
        imageUrl: source.image_url,
      })),
    }));
  const title = (lang === "en" ? keyword.keyword_en : keyword.keyword_ko) || keyword.keyword;
  return {
    status: sources.length ? "found" : "partial",
    snapshotId: record.snapshotId,
    id: keyword.keyword_id,
    keyword: title,
    updatedAt: keyword.created_at,
    summary: (lang === "en" ? keyword.summary_short_en : keyword.summary_short) ?? "",
    bullets: [],
    sources,
    deeplinks: buildSnsDeeplinks(title),
  };
}
