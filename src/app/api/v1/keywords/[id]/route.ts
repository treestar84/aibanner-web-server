import { NextRequest, NextResponse } from "next/server";
import {
  getActiveManualKeywordIds,
  getLatestSnapshotWithKeywords,
  getPublicKeywordForPage,
  getRecentHotKeyword,
  getKeywordById,
  getSourcesByKeyword,
  getKeywordSparkline,
} from "@/lib/db/queries";
import { isManualKeywordId } from "@/lib/manual-keywords";
import { isOfficialSource } from "@/lib/pipeline/official_sites";
import { classifySourceCategory } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import { keywordViewLifecycleDays } from "@/lib/api/bounded_integer";

export const runtime = "nodejs";
export const revalidate = 0;

type SourceType = "news" | "social" | "data";
const SOURCE_TYPES: SourceType[] = ["news", "social", "data"];

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const snapshotIdParam = url.searchParams.get("snapshotId");
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ko";

    if (snapshotIdParam !== null &&
        (!snapshotIdParam.trim() || snapshotIdParam.length > 100)) {
      return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
    }

    // 명시된 회차는 웹 미리보기와 동일한 공개 행만 읽는다. 구버전도
    // 최신 행이 존재하면 낮은 순위나 짧은 요약을 이유로 바꾸지 않는다.
    const latest = snapshotIdParam === null
      ? await getLatestSnapshotWithKeywords("realtime", true)
      : null;
    const exact = snapshotIdParam !== null
      ? await getPublicKeywordForPage(id, snapshotIdParam)
      : latest && await getKeywordById(id, latest.snapshot_id);
    const recovered = !exact && latest
      ? await getRecentHotKeyword(id, keywordViewLifecycleDays())
      : null;
    const keyword = exact ?? recovered;

    if (!keyword) {
      return NextResponse.json({ error: "Keyword not found" }, { status: 404 });
    }

    if (isManualKeywordId(keyword.keyword_id)) {
      const activeManualKeywordIds =
        await getActiveManualKeywordIds("realtime");
      if (!activeManualKeywordIds.has(keyword.keyword_id)) {
        return NextResponse.json(
          { error: "Keyword not found" },
          { status: 404 },
        );
      }
    }

    const sources = await getSourcesByKeyword(keyword.snapshot_id, id);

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
      items: categorized[type]
        .sort((a, b) => {
          const dateA = a.published_at_utc
            ? new Date(a.published_at_utc).getTime()
            : 0;
          const dateB = b.published_at_utc
            ? new Date(b.published_at_utc).getTime()
            : 0;
          return dateB - dateA;
        })
        .map((s) => ({
          title: lang === "en" ? s.title_en || s.title : s.title_ko || s.title,
          url: s.url,
          source: s.domain,
          publishedAt: s.published_at_utc,
          snippet: s.snippet ?? "",
          imageUrl: s.image_url,
          isOfficial: isOfficialSource(s.url, keyword),
        })),
    })).filter((g) => g.items.length > 0);

    const localizedKeyword =
      lang === "en"
        ? keyword.keyword_en || keyword.keyword
        : keyword.keyword_ko || keyword.keyword;

    const bulletsRaw =
      lang === "en"
        ? keyword.bullets_en || keyword.bullets_ko || "[]"
        : keyword.bullets_ko || "[]";
    let bullets: string[] = [];
    try {
      bullets = JSON.parse(bulletsRaw);
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
    }

    // Phase 3 §5.2.6 (PRD 2026-04-23): SNS·검색 deeplink 4종.
    // localizedKeyword(현재 lang에 맞춘 표기) 기준으로 검색 URL을 만든다.
    const deeplinks = buildSnsDeeplinks(localizedKeyword);
    const sparkline = await getKeywordSparkline(id);

    return NextResponse.json(
      {
        snapshotId: keyword.snapshot_id,
        id: keyword.keyword_id,
        keyword: localizedKeyword,
        updatedAt: keyword.created_at,
        summary:
          lang === "en"
            ? keyword.summary_short_en || keyword.summary_short
            : keyword.summary_short,
        bullets,
        sources: grouped,
        deeplinks,
        // 순위 밖에 묶인 소식은 순위를 말하지 않는다.
        rank: keyword.group_key ? 0 : keyword.rank,
        deltaRank: keyword.delta_rank,
        sparkline,
        notice:
          lang === "en"
            ? "Summaries and title translations are AI-generated."
            : "요약과 제목 번역은 AI가 생성했습니다.",
      },
      {
        headers: {
          "Cache-Control": recovered || isManualKeywordId(keyword.keyword_id)
            ? "private, no-store"
            : "public, s-maxage=900, stale-while-revalidate=300",
        },
      },
    );
  } catch (err) {
    console.error("[/api/v1/keywords/:id]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
