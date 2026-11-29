import { NextRequest, NextResponse } from "next/server";
import { publishContentMedia } from "@/lib/content/publisher";
export const runtime = "nodejs";
export const maxDuration = 180;
export async function GET(req: NextRequest) {
  if (
    !process.env.CRON_SECRET ||
    req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`
  )
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await publishContentMedia());
  } catch (error) {
    console.error("[content/media]", error);
    return NextResponse.json(
      { error: "Optional media unavailable" },
      { status: 503 },
    );
  }
}
