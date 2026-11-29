import { NextRequest, NextResponse } from 'next/server';

export interface PostReactionRow {
  event_id: string;
  post_id: number;
  title: string;
  created_at: string | Date;
}
export interface PostReactionDependencies {
  authorize: (request: NextRequest) => Promise<{ deviceId: string } | NextResponse>;
  load: (deviceId: string) => Promise<PostReactionRow[]>;
  now?: () => Date;
}

/** Reads actual currently-active like events, never a delta of aggregate counts. */
export function createPostReactionsHandler(dependencies: PostReactionDependencies) {
  return async (request: NextRequest) => {
    const headers = { 'Cache-Control': 'private, no-store' };
    // Capture before the query so events arriving during the first read are not lost.
    const receivedAt = (dependencies.now?.() ?? new Date()).toISOString();
    try {
      const auth = await dependencies.authorize(request);
      if (auth instanceof NextResponse) {
        auth.headers.set('Cache-Control', headers['Cache-Control']);
        return auth;
      }
      const rows = await dependencies.load(auth.deviceId);
      const seen = new Set<string>();
      const items = rows.slice(0, 50).flatMap(row => {
        const date = new Date(row.created_at);
        if (!Number.isSafeInteger(Number(row.post_id)) || Number(row.post_id) <= 0 ||
            !/^[a-f0-9]{32}$/.test(row.event_id) || seen.has(row.event_id) || Number.isNaN(date.getTime())) return [];
        seen.add(row.event_id);
        return [{ id: row.event_id, postId: Number(row.post_id), title: String(row.title ?? '').slice(0, 160), createdAt: date.toISOString() }];
      });
      return NextResponse.json({ available: true, items, receivedAt, retentionDays: 30, limit: 50 }, { headers });
    } catch {
      // No token, device identifier, viewer hash, or post body is logged.
      return NextResponse.json({ error: 'Reaction updates unavailable' }, { status: 503, headers });
    }
  };
}
