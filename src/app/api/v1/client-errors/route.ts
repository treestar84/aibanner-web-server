import { limitedJson } from "@/lib/api/limited-json";
import { NextRequest, NextResponse } from "next/server";
import { parseClientMeta, parseErrorItems } from "@/lib/api/client_reports";
import { recordClientErrors } from "@/lib/db/telemetry";

export const runtime = "nodejs";
export const revalidate = 0;

// Flutter 앱의 크래시/에러 배치 리포트 수신.
// (fingerprint, day, app_version) 단위로 그룹 집계 — 원시 이벤트는 저장하지 않는다.

export async function POST(req: NextRequest) {
  try {
    let body: unknown;
    try { body = await limitedJson(req); }
    catch { return NextResponse.json({ error: "Payload too large" }, { status: 413 }); }
    const meta = parseClientMeta(body);
    if (!meta) {
      return NextResponse.json({ error: "Invalid client meta" }, { status: 400 });
    }
    const payload = body as Record<string, unknown>;
    const raw = payload.errors;
    const items = parseErrorItems(raw);
    // 새 앱은 한 묶음 전체를 확인한 뒤에만 대기열에서 제거한다.
    // 구버전의 상한 초과 요청은 기존 수신 규약을 유지한다.
    if (payload.requireFullAck === true && (!Array.isArray(raw) || items.length !== raw.length)) {
      return NextResponse.json({ error: "Invalid batch", accepted: 0 }, { status: 400 });
    }
    if (items.length === 0) {
      return NextResponse.json({ ok: true, accepted: 0 });
    }
    const accepted = await recordClientErrors(meta, items);
    return NextResponse.json({ ok: true, accepted });
  } catch {
    console.error("[/api/v1/client-errors] Failed to save error reports");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
