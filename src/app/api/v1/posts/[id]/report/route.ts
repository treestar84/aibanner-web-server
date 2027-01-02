import { NextRequest, NextResponse } from "next/server";
import { limitedJson } from "@/lib/api/limited-json";
import { parsePositivePostId } from "@/lib/community-post";
import { reportPost } from "@/lib/db/community-review";
import { requirePostToken } from "@/lib/post-token-auth";

export const runtime = "nodejs";
export const revalidate = 0;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const auth = await requirePostToken(req);
    if (auth instanceof NextResponse) return auth;
    const postId = parsePositivePostId((await params).id);
    if (postId === null) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    let body;
    try {
      body = req.body === null ? {} : await limitedJson(req, 2048);
    } catch {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid report" }, { status: 400 });
    }
    // 구버전은 reason만 보낸다. 신고자나 피신고자의 기기 ID는 입력받지 않는다.
    const target = "target" in body ? body.target : "post";
    if (target !== "post" && target !== "image" && target !== "author") {
      return NextResponse.json({ error: "Invalid target" }, { status: 400 });
    }
    const result = await reportPost(postId, auth, target);
    if (result.status === 404) return NextResponse.json({ error: "Post not found" }, { status: 404 });
    if (result.status === 409) return NextResponse.json({ error: "Already reported" }, { status: 409 });
    return NextResponse.json({ ok: true, target, reportCount: result.reportCount, threshold: result.threshold });
  } catch {
    console.error("[community] Unable to save report");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
