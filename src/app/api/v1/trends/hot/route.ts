import { apiFailureKind } from "@/lib/api-failure";
import { editionSummary } from "@/lib/edition-copy";
import { articleImage, isArticleLink } from "@/lib/article-link";
import { boundedInteger, keywordViewLifecycleDays } from "@/lib/api/bounded_integer";
import { NextRequest, NextResponse } from "next/server";
import {
  getActiveManualKeywordVisibility,
  getHotKeywords,
  getLatestSnapshotWithKeywords,
} from "@/lib/db/queries";
import { normalizePrimaryType } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import { parsePipelineMode } from "@/lib/pipeline/mode";
import { buildFreshness, cacheControlByMode, nextHotExpiry } from "@/lib/api/freshness";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";

export const runtime = "nodejs";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const limit = boundedInteger(url.searchParams.get("limit"), 10, 1, 50);
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ko";
    const lifecycleDays = keywordViewLifecycleDays();
    const requestedMode = parsePipelineMode(url.searchParams.get("mode"), "realtime");

    const snapshot =
      await getLatestSnapshotWithKeywords(requestedMode, true);
    if (!snapshot) {
      return NextResponse.json(
        { error: "No snapshot available yet" },
        { status: 404 }
      );
    }

    const keywords = await getHotKeywords(
      lifecycleDays,
      Math.max(limit * 4, 100),
      10,
      snapshot.pipeline_mode
    );
    const { ids: activeManualKeywordIds, expiries } = await getActiveManualKeywordVisibility(snapshot.pipeline_mode);
    const visibleKeywords = filterActiveSnapshotKeywords(
      keywords,
      activeManualKeywordIds
    ).slice(0, limit);

    const now = new Date();
    const nextExpiryAt = nextHotExpiry(visibleKeywords, expiries);
    return NextResponse.json(
      {
        mode: snapshot.pipeline_mode,
        freshness: buildFreshness(snapshot.updated_at_utc, snapshot.next_update_at_utc, now, snapshot.publication_times),
        snapshotId: snapshot.snapshot_id,
        updatedAt: snapshot.updated_at_utc,
        lifecycleDays,
        nextExpiryAt,
        topRankLimit: 10,
        items: visibleKeywords.map((kw) => {
          const localizedKeyword = lang === "en"
            ? (kw.keyword_en || kw.keyword)
            : (kw.keyword_ko || kw.keyword);
          const localizedTopTitle = lang === "en"
            ? (kw.top_source_title_en || kw.top_source_title)
            : (kw.top_source_title_ko || kw.top_source_title);

          return {
            id: kw.keyword_id,
            // 조회수 목록은 여러 회차를 합친다. 상세 API는 이 회차의 행만 읽는다.
            snapshotId: kw.snapshot_id,
            keyword: localizedKeyword,
            rank: kw.rank,
            deltaRank: kw.delta_rank,
            isNew: kw.is_new,
            viewCount: kw.view_count,
            lastViewedAt: kw.last_viewed_at,
            summaryShort: editionSummary(kw, lang === "en"),
            primaryType: normalizePrimaryType(kw.primary_type, {
              type: kw.primary_type,
              domain: kw.top_source_domain,
              url: kw.top_source_url,
              title: localizedTopTitle,
            }),
            topSource: isArticleLink(kw.top_source_url)
              ? {
                  title: localizedTopTitle,
                  url: kw.top_source_url,
                  source: kw.top_source_domain,
                  snippet: null,
                  imageUrl: articleImage(kw.top_source_image_url),
                }
              : null,
            // Phase 3 §5.2.6: SNS·검색 deeplink 4종 (keyword detail 응답과 동일 shape)
            deeplinks: buildSnsDeeplinks(localizedKeyword),
          };
        }),
      },
      {
        headers: {
          "Cache-Control": cacheControlByMode(snapshot.pipeline_mode, "hot", snapshot.next_update_at_utc, now, nextExpiryAt),
        },
      }
    );
  } catch (err) {
    console.error("[/api/v1/trends/hot]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
