import { apiFailureKind } from "@/lib/api-failure";
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db/client";
import { requirePostToken } from "@/lib/post-token-auth";
import { parsePositivePostId } from "@/lib/community-post";

import { getPublicCommunityPost } from "@/lib/db/public-community-post";

export const runtime = "nodejs";
export const revalidate = 0;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const postId = parsePositivePostId(id);
    if (postId === null) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const post = await getPublicCommunityPost(postId);
    if (!post) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    return NextResponse.json({ item: post.item });
  } catch (err) {
    console.error("[/api/v1/posts/[id]][GET]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// 소프트 삭제: 본인이 작성한 author_type='user' 글만 status='removed_by_author'로 전환한다.
// 'removed_by_admin'은 관리자 전용 사유이므로 여기서는 사용하지 않는다. 실제 DELETE는 절대 하지 않는다.
export async function DELETE(req: NextRequest, { params }: RouteParams) {
  try {
    const auth = await requirePostToken(req);
    if (auth instanceof NextResponse) return auth;

    const { id } = await params;
    const postId = parsePositivePostId(id);
    if (postId === null) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const result = await sql`
      UPDATE expert_picks SET status = 'removed_by_author'
      WHERE id = ${postId} AND author_device_id = ${auth.deviceId} AND author_type = 'user'
      RETURNING id
    `;
    if (result.length === 0) {
      return NextResponse.json({ error: "Post not found or not owned by this device" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[/api/v1/posts/[id]][DELETE]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
