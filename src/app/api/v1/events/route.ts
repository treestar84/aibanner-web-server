import { limitedJson } from "@/lib/api/limited-json";
import { NextRequest, NextResponse } from "next/server";
import { parseClientMeta, parseEventItems } from "@/lib/api/client_reports";
import { recordAnalyticsEvents } from "@/lib/db/telemetry";

export const runtime = "nodejs";
export const revalidate = 0;

// 익명 애널리틱스 이벤트 배치 수신.
// 클라이언트가 이름별 카운트로 사전 집계해 보내며, 서버는 일 단위로만 저장한다
// (개별 행동 로그·타임스탬프·IP는 저장하지 않음).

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
    const raw = payload.events;
    const items = parseEventItems(raw);
    // 새 앱은 한 묶음 전체를 확인한 뒤에만 대기열에서 제거한다.
    // 구버전의 상한 초과 요청은 기존 수신 규약을 유지한다.
    if (payload.requireFullAck === true && (!Array.isArray(raw) || items.length !== raw.length)) {
      return NextResponse.json({ error: "Invalid batch", accepted: 0 }, { status: 400 });
    }
    const accepted = await recordAnalyticsEvents(meta, items);
    return NextResponse.json({ ok: true, accepted });
  } catch {
    console.error("[/api/v1/events] Failed to save event counts");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
