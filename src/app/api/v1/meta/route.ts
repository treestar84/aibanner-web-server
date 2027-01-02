import { apiFailureKind } from "@/lib/api-failure";
import { NextRequest, NextResponse } from "next/server";
import { getLatestSnapshot, getLatestSnapshotWithKeywords } from "@/lib/db/queries";
import { parsePipelineMode } from "@/lib/pipeline/mode";
import { buildFreshness, cacheControlByMode } from "@/lib/api/freshness";
import { scheduleKstForMode } from "@/lib/pipeline/schedule";

export const runtime = "nodejs";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const requestedMode = parsePipelineMode(
      req.nextUrl.searchParams.get("mode"),
      "realtime"
    );
    const snapshot =
      (await getLatestSnapshotWithKeywords(requestedMode)) ??
      (await getLatestSnapshot(requestedMode)) ??
      (await getLatestSnapshotWithKeywords()) ??
      (await getLatestSnapshot());
    if (!snapshot) {
      return NextResponse.json(
        { error: "No snapshot available yet" },
        { status: 404 }
      );
    }

    const now = new Date();
    return NextResponse.json(
      {
        mode: snapshot.pipeline_mode,
        freshness: buildFreshness(snapshot.updated_at_utc, snapshot.next_update_at_utc, now, snapshot.publication_times),
        latestSnapshotId: snapshot.snapshot_id,
        updatedAt: snapshot.updated_at_utc,
        nextUpdateAt: snapshot.next_update_at_utc,
        scheduleKst: scheduleKstForMode(snapshot.pipeline_mode),
        policy: {
          attribution: req.nextUrl.searchParams.get("lang") === "en"
            ? "Summaries include links to the original sources. AI generates the summaries and translates the headlines."
            : "모든 요약은 출처 링크와 함께 제공됩니다. 요약과 제목 번역은 AI가 생성했습니다.",
          takedown_contact: "angelyrlove7@gmail.com",
        },
      },
      {
        headers: {
          "Cache-Control": cacheControlByMode(snapshot.pipeline_mode, "meta", snapshot.next_update_at_utc, now),
        },
      }
    );
  } catch (err) {
    console.error("[/api/v1/meta]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
