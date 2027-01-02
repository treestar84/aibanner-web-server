import { apiFailureKind } from "@/lib/api-failure";
import { contentBundlesEnabled } from "@/lib/deferred-rollout";
import { NextRequest, NextResponse } from "next/server";
import { readCommunitySection } from "@/lib/content/community";
export const runtime = "nodejs";
export const revalidate = 0;
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("schema") !== "1")
    return NextResponse.json({ error: "Unsupported schema" }, { status: 400 });
  if (!contentBundlesEnabled()) {
    return NextResponse.json({ error: "Content temporarily unavailable" }, { status: 503 });
  }
  try {
    const section = await readCommunitySection();
    const headers = {
      "Cache-Control": "public, max-age=0",
      "Vercel-CDN-Cache-Control":
        "public, s-maxage=300, stale-while-revalidate=60, stale-if-error=86400",
      ETag: `"${section.revision}"`,
    };
    if (req.headers.get("if-none-match") === headers.ETag)
      return new NextResponse(null, { status: 304, headers });
    return NextResponse.json({ schema: 1, ...section }, { headers });
  } catch (err) {
    console.error("[content/community-head]", apiFailureKind(err));
    return NextResponse.json(
      { error: "Content temporarily unavailable" },
      { status: 503 },
    );
  }
}
