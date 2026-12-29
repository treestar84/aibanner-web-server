import { limitedJson } from "@/lib/api/limited-json";
import { NextRequest, NextResponse } from "next/server";
import { normalizeKeywordIds, trackKeywordViews } from "@/lib/keyword-view-tracking";

export const runtime = "nodejs";
export const revalidate = 0;

const MAX_BATCH_BYTES = 16 * 1024;

export async function POST(req: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await limitedJson(req, MAX_BATCH_BYTES);
    } catch {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }
    const ids = body && typeof body === "object" && "ids" in body ? body.ids : null;

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: "ids must be a non-empty array" }, { status: 400 });
    }

    const validIds = normalizeKeywordIds(ids);

    if (validIds.length === 0) {
      return NextResponse.json({ error: "No valid ids provided" }, { status: 400 });
    }

    const result = await trackKeywordViews(req, validIds);
    return NextResponse.json({
      ok: true,
      counted: result.counted,
      ignored: validIds.length - result.valid.length,
      trackingEnabled: result.trackingEnabled,
    });
  } catch {
    console.error("[/api/v1/keywords/views] Failed to record keyword views");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
