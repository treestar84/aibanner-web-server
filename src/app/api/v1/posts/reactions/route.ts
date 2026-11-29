import { NextRequest, NextResponse } from "next/server";
import { sql } from '@/lib/db/client';
import { requirePostToken } from '@/lib/post-token-auth';
import { createPostReactionsHandler, type PostReactionRow } from '@/lib/post-reactions';

export const runtime = 'nodejs';
export const revalidate = 0;

const readReactions = createPostReactionsHandler({
  authorize: requirePostToken,
  load: async (deviceId) => (await sql`
    SELECT md5(e.content_id || ':' || e.viewer_hash || ':' ||
               to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')) AS event_id,
           ep.id AS post_id,
           COALESCE(NULLIF(ep.title_ko, ''), LEFT(ep.body_ko, 80)) AS title,
           e.created_at
    FROM expert_picks ep
    JOIN content_like_events e ON e.content_type = 'expertPicks' AND e.content_id = ep.id::text
    WHERE ep.author_device_id = ${deviceId}
      AND ep.author_type = 'user' AND ep.status = 'visible'
      AND e.created_at >= NOW() - INTERVAL '30 days'
    ORDER BY e.created_at DESC, ep.id DESC, e.viewer_hash ASC
    LIMIT 50
  `) as PostReactionRow[],
});


export function GET(req: NextRequest) {
  if (process.env.POST_REACTIONS_ENABLED !== "1") {
    return NextResponse.json({ available: false }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  return readReactions(req);
}
