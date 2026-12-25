import {
  searchResourceGuardsEnabled,
  snapshotPublicationEnabled,
  uploadResourceGuardsEnabled,
} from "@/lib/deferred-rollout";
import { assertSnapshotPublicationSchema, getLatestSnapshotWithKeywords } from "@/lib/db/queries";
import { acquireLease, pruneResourceGuards, releaseLease } from "@/lib/db/resource-guards";
import { latestDueSlot, resolveScheduleUtc } from "@/lib/pipeline/schedule";
import { publishContentBundles } from "@/lib/content/publisher";
import type { PipelineMode } from "@/lib/pipeline/mode";
import { NextRequest, NextResponse } from "next/server";
import { runSnapshotPipeline } from "@/lib/pipeline/snapshot";
import { parsePipelineMode } from "@/lib/pipeline/mode";
import {
  runRetentionPolicy,
  type RetentionRunResult,
} from "@/lib/pipeline/retention";
import { collectAndStoreYoutubeRecommendations, cleanOldYoutubeVideos } from "@/lib/pipeline/youtube_recommend_source";
import {
  runTierDemotionBatch,
  runPostSurvivalPointsBatch,
} from "@/lib/pipeline/tier-demotion";
import { markCleanupDone, shouldRunCleanup } from "@/lib/pipeline/daily_cleanup";
import { pruneTelemetry } from "@/lib/db/telemetry";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby 플랜 함수 허용치 내에서 여유 확보

export async function GET(req: NextRequest) {
  // Vercel Cron 인증 헤더 또는 CRON_SECRET 검증
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const mode = parsePipelineMode(req.nextUrl.searchParams.get("mode"));
  // 정리할 때가 됐는지는 서버가 정한다. retention=1은 수동 실행용이다.
  const runRetention =
    req.nextUrl.searchParams.get("retention") === "1" || (await shouldRunCleanup());
  if (!snapshotPublicationEnabled()) return runSnapshotCron(mode, runRetention);

  const leaseKey = `snapshot:${mode}`;
  let lease: string | null;
  try {
    lease = await acquireLease(leaseKey, 360);
  } catch {
    return NextResponse.json({ error: "Pipeline guard unavailable" }, { status: 503 });
  }
  if (!lease) {
    return NextResponse.json({ error: "Pipeline already running" }, {
      status: 429,
      headers: { "Retry-After": "60" },
    });
  }
  try {
    try {
      await assertSnapshotPublicationSchema();
    } catch {
      return NextResponse.json({ error: "Pipeline publication schema unavailable" }, { status: 503 });
    }
    await pruneResourceGuards().catch((error) => console.error("[cron/guards-prune]", error));
    if (req.nextUrl.searchParams.get("due") === "1") {
      const latest = await getLatestSnapshotWithKeywords(mode);
      const due = latestDueSlot(new Date(), resolveScheduleUtc(mode));
      if (latest && new Date(latest.updated_at_utc) >= due) {
        const retention = await runScheduledRetention(runRetention);
        const tier = await runScheduledTierDemotion(runRetention && retention.retentionError === null);
        const contentPublication = await publishAfterSnapshot(mode);
        return NextResponse.json({
          ok: true, skipped: "already_current", retentionExecuted: runRetention,
          ...tier, ...retention, contentPublication,
        });
      }
    }
    return await runSnapshotCron(mode, runRetention, true);
  } catch (error) {
    console.error("[cron/guarded-snapshot]", error);
    return NextResponse.json({ error: "Pipeline failed" }, { status: 500 });
  } finally {
    await releaseLease(leaseKey, lease).catch((error) => console.error("[cron/lease-release]", error));
  }
}

async function publishAfterSnapshot(mode: PipelineMode) {
  if (mode !== "realtime") return null;
  try {
    return await publishContentBundles();
  } catch (error) {
    console.error("[cron/content-publication]", error);
    return { error: "Content publication failed" };
  }
}

async function runSnapshotCron(mode: PipelineMode, runRetention: boolean, publish = false) {
  const startedAt = Date.now();

  // YouTube recommend collection (independent of snapshot pipeline)
  let youtubeResult: { inserted: number; skipped: number } | null = null;
  let youtubeError: string | null = null;
  try {
    youtubeResult = await collectAndStoreYoutubeRecommendations();
    await cleanOldYoutubeVideos();
  } catch (ytErr) {
    youtubeError = String(ytErr);
    console.error("[cron/youtube]", ytErr);
  }

  // 커뮤니티 게시판 주기 배치.
  // - post_survival: 매 크론 실행마다 돈다. 글은 24시간이 지나는 시점이 제각각이라
  //   하루 1회만 돌리면 포인트 지급이 최대 하루 늦어진다. expert_picks의
  //   point_awarded_survival 플래그로 멱등하므로 자주 돌아도 중복 지급은 없다.
  // - tier_demotion: 30일 무활동 + 14일 경과라는 느린 규칙이라 retention과
  //   같은 하루 1회 패스에서만 돈다. 정리가 실패하면 다음 실행에서 다시 하므로,
  //   하루에 두 번 강등하지 않도록 정리가 성공한 뒤에만 돈다.
  // 두 배치 모두 스냅샷 파이프라인과 독립적이므로 실패해도 크론 전체를 죽이지
  // 않고 에러만 응답에 실어 보낸다(youtube 스텝과 같은 방식).
  let postSurvivalCount: number | null = null;
  let postSurvivalError: string | null = null;
  try {
    postSurvivalCount = await runPostSurvivalPointsBatch();
  } catch (batchErr) {
    postSurvivalError = String(batchErr);
    console.error("[cron/post-survival-points]", batchErr);
  }

  try {
    const result = await runSnapshotPipeline({ mode });

    if (!publish && (searchResourceGuardsEnabled() || uploadResourceGuardsEnabled())) {
      await pruneResourceGuards().catch((error) => console.error("[cron/guards-prune]", error));
    }

    const retention = await runScheduledRetention(runRetention);
    const tier = await runScheduledTierDemotion(runRetention && retention.retentionError === null);
    const contentPublication = publish ? await publishAfterSnapshot(mode) : undefined;

    const durationMs = Date.now() - startedAt;
    return NextResponse.json({
      ok: true,
      contentPublication,
      mode: result.mode,
      snapshotId: result.snapshotId,
      keywordCount: result.keywordCount,
      reusedCount: result.reusedCount,
      newCount: result.keywordCount - result.reusedCount,
      retentionExecuted: runRetention,
      ...retention,
      youtube: youtubeResult,
      youtubeError,
      postSurvivalCount,
      postSurvivalError,
      ...tier,
      durationMs,
    });
  } catch (err) {
    console.error("[cron/snapshot]", err);
    return NextResponse.json(
      { error: "Pipeline failed", detail: String(err), youtube: youtubeResult, youtubeError },
      { status: 500 }
    );
  }
}

async function runScheduledTierDemotion(cleanupDone: boolean) {
  let tierDemotionCount: number | null = null;
  let tierDemotionError: string | null = null;
  if (cleanupDone) {
    try {
      tierDemotionCount = await runTierDemotionBatch();
    } catch (batchErr) {
      tierDemotionError = String(batchErr);
      console.error("[cron/tier-demotion]", batchErr);
    }
  }
  return { tierDemotionCount, tierDemotionError };
}

async function runScheduledRetention(runRetention: boolean) {
  let retention: RetentionRunResult | null = null;
  let retentionError: string | null = null;

  if (runRetention) {
    try {
      retention = await runRetentionPolicy();
      const deletedRows = Object.entries(retention)
        .reduce(
          (sum, [name, value]) => sum + (name.startsWith("deleted") ? Number(value) : 0),
          retention.expertPicks.deletedExpertPicks
        );
      console.log(`[cleanup] deleted ${deletedRows} expired rows`);
      await markCleanupDone(deletedRows);
    } catch (retentionErr) {
      retentionError = String(retentionErr);
      console.error("[cron/retention]", retentionErr);
    }
    try {
      await pruneTelemetry();
    } catch (pruneErr) {
      console.error("[cron/telemetry-prune]", pruneErr);
    }
  }
  return { retention, retentionError };
}

// Vercel Cron은 POST도 지원
export { GET as POST };
