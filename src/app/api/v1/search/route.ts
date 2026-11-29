import { searchResourceGuardsEnabled } from "@/lib/deferred-rollout";
import {
  guardedSearch,
  searchCacheKey,
  SearchUnavailable,
} from "@/lib/search-fallback";
import { searchGuardStore } from "@/lib/db/search-cache";
import { NextRequest, NextResponse } from "next/server";
import {
  getActiveManualKeywordIds,
  getLatestSnapshotWithKeywords,
  getSourcesByKeyword,
  searchKeywordsByText,
  incrementSearchRequestCount,
} from "@/lib/db/queries";
import { collectSources } from "@/lib/pipeline/tavily";
import { classifySourceCategory } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import { batchTranslateTitles } from "@/lib/pipeline/summarize";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import { cacheControlByMode } from "@/lib/api/freshness";

export const runtime = "nodejs";
export const revalidate = 0;

type SourceType = "news" | "social" | "data";
const SOURCE_TYPES: SourceType[] = ["news", "social", "data"];
const MAX_QUERY_LENGTH = 120;
const MAX_RESULT_LIMIT = 10;

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const q = url.searchParams.get("q")?.trim() ?? "";
    const requestedLimit = Number.parseInt(
      url.searchParams.get("limit") ?? "10",
      10,
    );
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), MAX_RESULT_LIMIT)
      : MAX_RESULT_LIMIT;
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ko";

    if (!q) {
      return NextResponse.json(
        { error: "q parameter is required" },
        { status: 400 },
      );
    }
    if (q.length > MAX_QUERY_LENGTH) {
      return NextResponse.json(
        {
          error: `q parameter must be ${MAX_QUERY_LENGTH} characters or fewer`,
        },
        { status: 400 },
      );
    }

    const normalized = q.toLowerCase();

    // 검색 원문은 저장하지 않는다. Data Safety 목적의 일별 익명 요청 수 집계만 한다.
    incrementSearchRequestCount().catch((err) =>
      console.error("[/api/v1/search] aggregate metric update error:", err),
    );

    // Get latest snapshot
    const snapshot = await getLatestSnapshotWithKeywords();

    if (snapshot) {
      // Try DB search first
      const keywords = await searchKeywordsByText(q, snapshot.snapshot_id);
      const activeManualKeywordIds = await getActiveManualKeywordIds(
        snapshot.pipeline_mode,
      );
      const visibleKeywords = filterActiveSnapshotKeywords(
        keywords,
        activeManualKeywordIds,
      );

      if (visibleKeywords.length > 0) {
        const keyword = visibleKeywords[0];
        const sources = await getSourcesByKeyword(
          snapshot.snapshot_id,
          keyword.keyword_id,
        );
        if (sources.length === 0) {
          // Lightweight 키워드(11~20)일 수 있으므로 Tavily fallback으로 계속 진행
          console.info("[search] No stored sources; using provider fallback");
        } else {
          const categorized: Record<SourceType, typeof sources> = {
            news: [],
            social: [],
            data: [],
          };
          for (const source of sources) {
            const category = classifySourceCategory(source);
            categorized[category].push(source);
          }

          const grouped = SOURCE_TYPES.map((type) => ({
            type,
            items: categorized[type].slice(0, limit).map((s) => ({
              title:
                lang === "en" ? s.title_en || s.title : s.title_ko || s.title,
              url: s.url,
              source: s.domain,
              publishedAt: s.published_at_utc,
              snippet: s.snippet ?? "",
              imageUrl: s.image_url,
            })),
          })).filter((g) => g.items.length > 0);

          const localizedKeyword =
            lang === "en"
              ? keyword.keyword_en || keyword.keyword
              : keyword.keyword_ko || keyword.keyword;
          return NextResponse.json(
            {
              id: keyword.keyword_id,
              keyword: localizedKeyword,
              updatedAt: keyword.created_at,
              summary:
                lang === "en"
                  ? keyword.summary_short_en || keyword.summary_short
                  : keyword.summary_short,
              bullets: [],
              sources: grouped,
              deeplinks: buildSnsDeeplinks(localizedKeyword),
            },
            {
              headers: {
                "Cache-Control": cacheControlByMode(
                  snapshot.pipeline_mode,
                  "search",
                ),
              },
            },
          );
        }
      }
    }

    // Tavily fallback: shared cache and atomic daily budget across instances.
    const produceFallback = async () => {
      const tavilySources = await collectSources(q);
      const fallbackGroups = SOURCE_TYPES.map((type) => ({
        type,
        items: (tavilySources[type] ?? []).slice(0, limit),
      }));

      const fallbackTitles = fallbackGroups.flatMap((group) =>
        group.items.map((item) => item.title),
      );

      // 제목 번역 + 검색어 번역을 배치 호출 1회로 합친다. 원래는
      // batchTranslateTitles를 별개로 두 번(제목 목록 1회 + 검색어 1회) 불렀는데,
      // 같은 배열 끝에 검색어를 붙여 한 번에 보내도 순서만 지키면 결과를 그대로
      // 나눠 쓸 수 있다 — Tavily fallback 1건당 OpenAI 호출을 1회로 줄인다
      // (2026-09-13 비용 점검). lang !== "ko"일 때는 원래도 번역을 안 했으므로
      // 동작 변화 없음.
      //
      // 2026-09-14 보강: q는 사용자 입력이라 개행이나 "1. " 같은 번호목록
      // 패턴이 섞여 있으면, 프롬프트 안에서 제목들과 같은 번호목록에 들어갈 때
      // 줄 파싱이 밀려 다른 제목들의 번역 결과까지 흔들 수 있다(합치기 전엔
      // q 혼자 있는 호출이라 영향 범위가 자기 자신으로 한정됐었다). 프롬프트에
      // 넣기 전에 공백류를 한 줄로 접어 줄 구조를 안정시킨다 — 표시용 폴백(q
      // 원문)은 그대로 둔다.
      let translatedFallbackTitles = fallbackTitles;
      let fallbackKeyword = q;
      if (lang === "ko") {
        const safeQueryForTranslation = q.replace(/\s+/g, " ");
        const translated = await batchTranslateTitles(
          [...fallbackTitles, safeQueryForTranslation],
          "ko",
        );
        translatedFallbackTitles = translated.slice(0, fallbackTitles.length);
        fallbackKeyword = translated[fallbackTitles.length] ?? q;
      }
      let titleCursor = 0;

      const grouped = fallbackGroups
        .map((group) => ({
          type: group.type,
          items: group.items.map((s) => ({
            title: translatedFallbackTitles[titleCursor++] ?? s.title,
            url: s.url,
            source: s.domain,
            publishedAt: s.publishedAt,
            snippet: s.snippet ?? "",
            imageUrl: s.imageUrl ?? "",
          })),
        }))
        .filter((g) => g.items.length > 0);

      const firstSnippet =
        tavilySources.news[0]?.snippet ??
        tavilySources.social[0]?.snippet ??
        tavilySources.data[0]?.snippet ??
        "";

      return {
        id: `search_${normalized}`,
        keyword: fallbackKeyword,
        updatedAt: new Date().toISOString(),
        summary: firstSnippet,
        bullets: [],
        sources: grouped,
        deeplinks: buildSnsDeeplinks(fallbackKeyword),
        };
    };
    if (!searchResourceGuardsEnabled()) {
      return NextResponse.json(await produceFallback(), {
        headers: { "Cache-Control": cacheControlByMode("realtime", "search") },
      });
    }
    const fallback = await guardedSearch(searchCacheKey(q, lang, limit), produceFallback, searchGuardStore);
    return NextResponse.json(fallback.payload, {
      headers: {
        "Cache-Control": fallback.stale
          ? "no-store"
          : cacheControlByMode("realtime", "search"),
        "X-Search-Cache": fallback.stale ? "stale" : "fresh",
      },
    });
  } catch (err) {
    if (err instanceof SearchUnavailable)
      return NextResponse.json(
        { error: "Search temporarily unavailable", code: "SEARCH_CAPACITY" },
        {
          status: err.status,
          headers: {
            "Retry-After": String(err.retryAfter),
            "Cache-Control": "no-store",
          },
        },
      );
    console.error("[/api/v1/search]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
