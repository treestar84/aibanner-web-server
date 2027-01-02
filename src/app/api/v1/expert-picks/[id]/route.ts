import { apiFailureKind } from "@/lib/api-failure";
import { parsePositivePostId } from "@/lib/community-post";
import { publicEditorPick } from "@/lib/editor-text";
import { NextRequest, NextResponse } from "next/server";
import { getExpertPickById } from "@/lib/db/queries";

export const runtime = "nodejs";
export const revalidate = 3600;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const lang = req.nextUrl.searchParams.get("lang") === "en" ? "en" : "ko";
    const { id: idParam } = await params;
    const id = parsePositivePostId(idParam);
    if (id === null) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const item = await getExpertPickById(id);
    const pick = item && publicEditorPick(item, lang === "en");
    if (!pick) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(pick);
  } catch (err) {
    console.error("[/api/v1/expert-picks/[id]][GET]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
