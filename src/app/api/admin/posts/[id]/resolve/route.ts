import { NextRequest, NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/admin-auth";
import { limitedJson } from "@/lib/api/limited-json";
import { parsePositivePostId } from "@/lib/community-post";
import { resolveReports } from "@/lib/db/community-review";
import { awardPoints } from "@/lib/points-ledger";

export const runtime = "nodejs";
export const revalidate = 0;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const authError = await requireAdminRequest(req);
    if (authError) return authError;
    const postId = parsePositivePostId((await params).id);
    if (postId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const raw = await limitedJson(req, 2048).catch(() => null);
    const { action, revision, version, status } = (raw ?? {}) as Record<string, unknown>;
    if (action !== "remove" && action !== "restore" && action !== "dismiss" && action !== "ban") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
        typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 2147483647 ||
        typeof status !== "string" || status.length > 32) {
      return NextResponse.json({ error: "목록을 새로고침해 주세요." }, { status: 400 });
    }
    const result = await resolveReports(postId, action, revision, version, status);
    if (result.status !== 200) {
      return NextResponse.json({ error: "검토 대상이 변경되었습니다. 목록을 새로고침해 주세요." }, { status: result.status });
    }
    // 판정은 이미 확정됐다. 포인트 오류로 조치 자체를 재시도하지 않는다.
    let awardFailures = 0;
    for (const reporter of result.reporters) {
      try {
        await awardPoints(reporter, "accurate_report");
      } catch {
        awardFailures++;
      }
    }
    if (awardFailures) console.warn("[community] Failed reporter awards", { postId, awardFailures });
    return NextResponse.json({ ok: true, awardFailures });
  } catch {
    console.error("[community] Unable to resolve reports");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
