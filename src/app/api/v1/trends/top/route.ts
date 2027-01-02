import { apiFailureKind } from "@/lib/api-failure";
import { editionSummary } from "@/lib/edition-copy";
import { articleImage, isArticleLink } from "@/lib/article-link";
import { NextRequest, NextResponse } from "next/server";
import {
  getActiveManualKeywordIds,
  getLatestSnapshotWithKeywords,
  getTopKeywordsWithEvidence,
} from "@/lib/db/queries";
import { evidenceId } from "@/lib/api/evidence_id";
import { normalizePrimaryType } from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import { parsePipelineMode } from "@/lib/pipeline/mode";
import { buildFreshness, cacheControlByMode } from "@/lib/api/freshness";
import { getMinSupportedVersion } from "@/lib/api/app_version";
import {
  isTop20LightweightGuardEnabled,
  selectTopTrendDisplayKeywords,
} from "@/lib/api/top_trends_display_quality";
import { splitTrendGroups } from "@/lib/api/trend_groups";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";

export const runtime = "nodejs";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const limitParam = url.searchParams.get("limit");
    const limit = Math.min(50, Math.max(1, parseInt(limitParam ?? "10", 10)));
    const lang = url.searchParams.get("lang") === "en" ? "en" : "ko";
    const requestedMode = parsePipelineMode(url.searchParams.get("mode"), "realtime");

    const snapshot =
      (await getLatestSnapshotWithKeywords(requestedMode)) ??
      (await getLatestSnapshotWithKeywords());
    if (!snapshot) {
      return NextResponse.json(
        { error: "No snapshot available yet" },
        { status: 404 }
      );
    }

    const keywords = await getTopKeywordsWithEvidence(
      snapshot.snapshot_id,
      Math.max(limit * 4, 100)
    );
    const activeManualKeywordIds = await getActiveManualKeywordIds(snapshot.pipeline_mode);
    const activeKeywords = filterActiveSnapshotKeywords(
      keywords,
      activeManualKeywordIds
    );
    const { ranked, groups } = splitTrendGroups(activeKeywords, limit);
    const visibleKeywords = selectTopTrendDisplayKeywords(
      ranked,
      limit,
      isTop20LightweightGuardEnabled()
    );
    const toItem = (kw: (typeof keywords)[number]) => {
      const localizedKeyword = lang === "en"
        ? (kw.keyword_en || kw.keyword)
        : (kw.keyword_ko || kw.keyword);
      const localizedTopTitle = lang === "en"
        ? (kw.top_source_title_en || kw.top_source_title)
        : (kw.top_source_title_ko || kw.top_source_title);

      return {
        primaryType: normalizePrimaryType(kw.primary_type, {
          type: kw.primary_type,
          domain: kw.top_source_domain,
          url: kw.top_source_url,
          title: localizedTopTitle,
        }),
        id: kw.keyword_id,
        rank: kw.rank,
        keyword: localizedKeyword,
        deltaRank: kw.delta_rank,
        isNew: kw.is_new,
        score: kw.score,
        scoreBreakdown: {
          recency: kw.score_recency,
          frequency: kw.score_frequency,
          authority: kw.score_authority,
          velocity: kw.score_velocity,
          engagement: kw.score_engagement ?? 0,
          internal: kw.score_internal,
        },
        evidenceId: evidenceId(kw.evidence_urls),
        summaryShort: editionSummary(kw, lang === "en"),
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
    };

    const now = new Date();
    return NextResponse.json(
      {
        mode: snapshot.pipeline_mode,
        freshness: buildFreshness(snapshot.updated_at_utc, snapshot.next_update_at_utc, now, snapshot.publication_times),
        snapshotId: snapshot.snapshot_id,
        updatedAt: snapshot.updated_at_utc,
        nextUpdateAt: snapshot.next_update_at_utc,
        minSupportedVersion: getMinSupportedVersion(),
        items: visibleKeywords.map(toItem),
        groups: groups.map(({ groupKey, items }) => ({
          groupKey,
          items: items.map(toItem),
        })),
      },
      {
        headers: {
          "Cache-Control": cacheControlByMode(snapshot.pipeline_mode, "top", snapshot.next_update_at_utc, now),
        },
      }
    );
  } catch (err) {
    console.error("[/api/v1/trends/top]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
