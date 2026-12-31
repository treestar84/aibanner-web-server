import { snapshotPublicationEnabled } from "@/lib/deferred-rollout";
import { linkExisting, recordTrigger, triggerStatus } from "@/lib/db/snapshot-triggers";
import { scheduledPublication } from "@/lib/pipeline/publication-trigger";
import { claimRun, finishRun, recordPublicationReport, type RunSlot } from "@/lib/db/pipeline-guards";
import { assertSnapshotPublicationSchema, getLatestSnapshotWithKeywords } from "@/lib/db/queries";
import { acquireLease, pruneResourceGuards, releaseLease } from "@/lib/db/resource-guards";
import { latestDueSlot, resolveScheduleUtc, secondsSinceDueSlot } from "@/lib/pipeline/schedule";
import { publishContentBundles } from "@/lib/content/publisher";
import type { PipelineMode } from "@/lib/pipeline/mode";
import { NextRequest, NextResponse } from "next/server";
import { runSnapshotPipeline } from "@/lib/pipeline/snapshot";
import { parsePipelineMode } from "@/lib/pipeline/mode";
import {
  runRetentionPolicy,
  type RetentionRunResult,
} from "@/lib/pipeline/retention";
import { collectAndStoreYoutubeRecommendations, type YouTubeCollectionReport } from "@/lib/pipeline/youtube_recommend_source";
import { describeError } from "@/lib/pipeline/source_report";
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
  const now = new Date();
  const triggerId = req.headers.get("x-github-run-id");
  const scheduledAt = req.headers.get("x-scheduled-at");
  if ((triggerId !== null && !/^\d{1,24}$/.test(triggerId)) ||
      (scheduledAt !== null && !/^\d{10}$/.test(scheduledAt))) {
    return NextResponse.json({ error: "Invalid run metadata" }, { status: 400 });
  }
  const scheduledPath = req.nextUrl.pathname.replace(/\/$/, "").endsWith("/scheduled");
  const run: RunSlot | null = scheduledPath ? scheduledPublication(req.headers, now) : {
    mode, triggerId, slot: latestDueSlot(now, resolveScheduleUtc(mode)),
    scheduled: scheduledAt ? new Date(Number(scheduledAt) * 1000) : null,
  };
  if (!run || (!scheduledPath && (req.headers.has("ce-id") || req.headers.has("x-vercel-cron-schedule")))) {
    return NextResponse.json({ error: "Invalid or expired scheduled occurrence" }, { status: 400 });
  }
  const publish = snapshotPublicationEnabled();
  const leaseKey = `snapshot:${mode}`;
  let lease: string | null;
  try {
    if (run.triggerId && !await recordTrigger(run, now)) {
      const observed = await triggerStatus(run.triggerId);
      return observed?.ok
        ? NextResponse.json({ ...observed, skipped: "already_published" })
        : NextResponse.json({ error: "Trigger already received", state: observed?.state }, { status: 409 });
    }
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
    if (publish) await assertSnapshotPublicationSchema();
    const latest = await getLatestSnapshotWithKeywords(mode);
    if (latest && new Date(latest.updated_at_utc) >= run.slot) {
      await linkExisting(run, latest.snapshot_id);
      return NextResponse.json({
        ok: true, skipped: "already_current", snapshotId: latest.snapshot_id, triggerId: run.triggerId,
        scheduledUtc: run.scheduled, slotUtc: run.slot, arrivedAt: now,
      });
    }
    const state = await claimRun(run);
    if (state === "published") return NextResponse.json({ ok: true, skipped: "already_published" });
    if (state !== "claimed") {
      // 전송을 마쳤는지 확신할 수 없는 실행도 일괄 재발행하지 않는다.
      return NextResponse.json({ error: "Snapshot slot already attempted", state }, { status: 409 });
    }
    let runRetention = false;
    try {
      runRetention = req.nextUrl.searchParams.get("retention") === "1" || (await shouldRunCleanup());
    } catch {
      console.warn("[cron/cleanup] state unavailable, deferring maintenance");
    }
    if (runRetention) await pruneResourceGuards().catch(() => console.warn("[cron/guards-prune] failed"));
    return await runSnapshotCron(run, runRetention, publish, now);
  } catch (error) {
    console.error("[cron/guarded-snapshot]", describeError(error));
    return NextResponse.json({ error: "Pipeline failed" }, { status: 500 });
  } finally {
    await releaseLease(leaseKey, lease).catch((error) => console.error("[cron/lease-release]", describeError(error)));
  }
}

async function publishAfterSnapshot(mode: PipelineMode) {
  if (mode !== "realtime") return null;
  try {
    return await publishContentBundles();
  } catch (error) {
    console.error("[cron/content-publication]", describeError(error));
    return { error: "Content publication failed" };
  }
}

async function runSnapshotCron(run: RunSlot, runRetention: boolean, publish: boolean, arrivedAt: Date) {
  const { mode } = run;
  const startedAt = Date.now();
  const triggerLagSec = secondsSinceDueSlot(new Date(startedAt), resolveScheduleUtc(mode));
  console.log(`[cron/snapshot] mode=${mode} triggerLagSec=${triggerLagSec}`);

  // 영상 보관 기한과 삭제 건수는 일일 runRetentionPolicy에서 관리한다.
  let youtubeResult: YouTubeCollectionReport | null = null;
  let youtubeError: string | null = null;
  try {
    youtubeResult = await collectAndStoreYoutubeRecommendations();
    if (["failed", "disabled", "partial"].includes(youtubeResult.status)) {
      console.warn("[cron/youtube]", youtubeResult);
    }
  } catch (ytErr) {
    youtubeError = "YouTube collection failed";
    console.error("[cron/youtube]", describeError(ytErr));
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
    postSurvivalError = "Post survival batch failed";
    console.error("[cron/post-survival-points]", describeError(batchErr));
  }

  try {
    const result = await runSnapshotPipeline({ mode, run });

    const retention = await runScheduledRetention(runRetention);
    const tier = await runScheduledTierDemotion(runRetention && retention.retentionError === null);
    const contentPublication = publish ? await publishAfterSnapshot(mode) : undefined;

    const durationMs = Date.now() - startedAt;
    // Retain aggregate metrics even after Vercel logs expire. A failed
    // diagnostic write must never cause a second paid run.
    const report = {
      keywordCount: result.keywordCount, reusedCount: result.reusedCount,
      totalCount: result.totalCount, candidateCount: result.candidateCount,
      incompleteDetails: result.incompleteDetails, missedSlots: result.missedSlots,
      triggerLagSec, durationMs, sourceHealth: result.sourceHealth, sourceDates: result.sourceDates,
      collectionActivity: result.collectionActivity, publicationReview: result.publicationReview,
      searchHealth: result.searchHealth, modelUsage: result.modelUsage, youtube: youtubeResult,
      failedSteps: [
        ...(youtubeError ? ["youtube"] : []),
        ...(postSurvivalError ? ["postSurvival"] : []),
        ...(tier.tierDemotionError ? ["tierDemotion"] : []),
        ...(retention.retentionError ? ["retention"] : []),
        ...(contentPublication && "error" in contentPublication ? ["contentPublication"] : []),
      ],
    };
    await recordPublicationReport(run, result.snapshotId, report)
      .catch(() => console.warn("[cron/report] could not persist usage totals"));
    console.info("[cron/publication]", JSON.stringify({ snapshotId: result.snapshotId, ...report }));
    return NextResponse.json({
      ok: true,
      contentPublication,
      mode: result.mode,
      snapshotId: result.snapshotId,
      keywordCount: result.keywordCount,
      totalCount: result.totalCount,
      candidateCount: result.candidateCount,
      incompleteDetails: result.incompleteDetails,
      missedSlots: result.missedSlots,
      triggerLagSec,
      triggerId: run.triggerId,
      arrivedAt,
      slotUtc: run.slot.toISOString(),
      scheduledUtc: run.scheduled?.toISOString() ?? null,
      sourceHealth: result.sourceHealth,
      searchHealth: result.searchHealth,
      modelUsage: result.modelUsage,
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
    await finishRun(run, null).catch(() => console.warn("[cron/snapshot] status storage failed"));
    console.error("[cron/snapshot]", describeError(err));
    return NextResponse.json(
      { error: "Pipeline failed", youtube: youtubeResult, youtubeError },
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
      tierDemotionError = "Tier demotion batch failed";
      console.error("[cron/tier-demotion]", describeError(batchErr));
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
      retentionError = "Retention failed";
      console.error("[cron/retention]", describeError(retentionErr));
    }
    try {
      await pruneTelemetry();
    } catch (pruneErr) {
      console.error("[cron/telemetry-prune]", describeError(pruneErr));
    }
  }
  return { retention, retentionError };
}

// Vercel Cron은 POST도 지원
export { GET as POST };
