import { apiFailureKind } from "@/lib/api-failure";
import { publicEditorPick } from "@/lib/editor-text";
import { NextRequest, NextResponse } from "next/server";
import { listExpertPicks, getExpertPickMaxUpdatedAt } from "@/lib/db/queries";

export const runtime = "edge";
export const revalidate = 3600;

// 모바일 앱 기본값 — 둘러보기 목록이 과거 글까지 무한정 쌓이지 않도록
// "최신 15개"로 고정한다. 과거 글을 더 보고 싶으면 웹(/expert-picks)을
// 안내한다 (거긴 최대 50개까지 보여준다).
const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 100;

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

export async function GET(req: NextRequest) {
  try {
    const lang = req.nextUrl.searchParams.get("lang") === "en" ? "en" : "ko";
    const limit = parseLimit(req.nextUrl.searchParams.get("limit"));

    const ifModifiedSince = req.headers.get("if-modified-since");
    // Old English validators also covered untranslated rows. Send the
    // filtered list once per CDN cache window, even for a stale client.
    const maxUpdatedAt = lang === "ko" ? await getExpertPickMaxUpdatedAt() : null;

    if (ifModifiedSince && maxUpdatedAt) {
      const clientDate = new Date(ifModifiedSince).getTime();
      const serverDate = new Date(maxUpdatedAt).getTime();
      if (!isNaN(clientDate) && serverDate <= clientDate) {
        return new NextResponse(null, { status: 304 });
      }
    }

    const rows = await listExpertPicks(true, limit);
    let latest = 0;
    const items = rows.flatMap((row) => {
      const pick = publicEditorPick(row, lang === "en");
      if (!pick) return [];
      if (lang === "en") {
        const changed = new Date(row.updated_at).getTime();
        if (Number.isFinite(changed)) latest = Math.max(latest, changed);
      }
      return [pick];
    });
    const updatedAt = latest > 0 ? new Date(latest).toISOString() : maxUpdatedAt;

    const headers: Record<string, string> = {
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    };
    if (maxUpdatedAt) headers["Last-Modified"] = new Date(maxUpdatedAt).toUTCString();

    return NextResponse.json({ items, updatedAt }, { headers });
  } catch (err) {
    console.error("[/api/v1/expert-picks][GET]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
