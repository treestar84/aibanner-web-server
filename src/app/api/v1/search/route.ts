import { editionSummary } from "@/lib/edition-copy";
import { NextRequest, NextResponse } from "next/server";
import {
  getActiveManualKeywordIds,
  getLatestSnapshotWithKeywords,
  getSourcesByKeyword,
  searchKeywordsByText,
  incrementSearchRequestCount,
} from "@/lib/db/queries";
import { classifySourceCategory } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import { cacheControlByMode } from "@/lib/api/freshness";

export const runtime = "nodejs";
export const revalidate = 0;

type SourceType = "news" | "social" | "data";
const SOURCE_TYPES: SourceType[] = ["news", "social", "data"];
const MAX_QUERY_LENGTH = 120;
const MAX_RESULT_LIMIT = 10;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const q = searchParams.get("q")?.trim() ?? "";
    const requestedLimit = Number.parseInt(searchParams.get("limit") ?? "10", 10);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), MAX_RESULT_LIMIT)
      : MAX_RESULT_LIMIT;
    const lang = searchParams.get("lang") === "en" ? "en" : "ko";

    if (!q) {
      return NextResponse.json({ error: "q parameter is required" }, { status: 400 });
    }
    if (q.length > MAX_QUERY_LENGTH) {
      return NextResponse.json(
        { error: `q parameter must be ${MAX_QUERY_LENGTH} characters or fewer` },
        { status: 400 },
      );
    }

    // Keep the existing anonymous daily count without storing the query.
    incrementSearchRequestCount().catch(() =>
      console.warn("[search] aggregate metric update failed"),
    );

    const snapshot = await getLatestSnapshotWithKeywords();
    if (!snapshot) {
      return NextResponse.json(
        { error: "Search temporarily unavailable" },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "60" } },
      );
    }

    const keywords = await searchKeywordsByText(q, snapshot.snapshot_id);
    const activeManualKeywordIds = await getActiveManualKeywordIds(snapshot.pipeline_mode);
    const [keyword] = filterActiveSnapshotKeywords(keywords, activeManualKeywordIds);
    if (!keyword) {
      return NextResponse.json(
        {
          status: "empty",
          id: `search_${q.toLowerCase()}`,
          keyword: q,
          updatedAt: snapshot.updated_at_utc,
          summary: "",
          bullets: [],
          sources: [],
          deeplinks: buildSnsDeeplinks(q),
        },
        { headers: NO_STORE },
      );
    }

    const sources = await getSourcesByKeyword(snapshot.snapshot_id, keyword.keyword_id);
    const categorized: Record<SourceType, typeof sources> = { news: [], social: [], data: [] };
    for (const source of sources) {
      categorized[classifySourceCategory(source)].push(source);
    }
    const grouped = SOURCE_TYPES
      .filter((type) => categorized[type].length > 0)
      .map((type) => ({
        type,
        items: categorized[type].slice(0, limit).map((source) => ({
          title: lang === "en" ? source.title_en || source.title : source.title_ko || source.title,
          url: source.url,
          source: source.domain,
          publishedAt: source.published_at_utc,
          snippet: source.snippet ?? "",
          imageUrl: source.image_url,
        })),
      }));

    const localizedKeyword = lang === "en"
      ? keyword.keyword_en || keyword.keyword
      : keyword.keyword_ko || keyword.keyword;

    return NextResponse.json(
      {
        status: grouped.length > 0 ? "found" : "partial",
        id: keyword.keyword_id,
        keyword: localizedKeyword,
        updatedAt: keyword.created_at,
        summary: editionSummary(keyword, lang === "en"),
        bullets: [],
        sources: grouped,
        deeplinks: buildSnsDeeplinks(localizedKeyword),
      },
      { headers: { "Cache-Control": cacheControlByMode(snapshot.pipeline_mode, "search") } },
    );
  } catch {
    console.warn("[search] stored lookup failed");
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers: NO_STORE },
    );
  }
}
