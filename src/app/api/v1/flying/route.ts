import { apiFailureKind } from "@/lib/api-failure";
import { NextRequest, NextResponse } from "next/server";
import { requirePostToken } from "@/lib/post-token-auth";
import { getFlyingTotals } from "@/lib/receipts";

export const runtime = "nodejs";
export const revalidate = 0;

// 내 flying = 앱에서 공유·복사한 횟수(shares) + 내 영수증 링크를 남이 연 횟수(opens).
export async function GET(req: NextRequest) {
  try {
    const auth = await requirePostToken(req);
    if (auth instanceof NextResponse) return auth;
    return NextResponse.json(await getFlyingTotals(auth.deviceId));
  } catch (err) {
    console.error("[/api/v1/flying][GET]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
