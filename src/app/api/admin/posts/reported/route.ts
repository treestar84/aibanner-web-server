import { NextRequest, NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/admin-auth";
import { pendingReports } from "@/lib/db/community-review";

export const runtime = "nodejs";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const authError = await requireAdminRequest(req);
    if (authError) return authError;
    const items = await pendingReports();
    return NextResponse.json({ items, count: items.length }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    console.error("[community] Review queue unavailable");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
