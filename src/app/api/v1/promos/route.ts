import { apiFailureKind } from "@/lib/api-failure";
import { hasEnglishPromo, publicPromos } from "@/lib/promo-language";
import { NextRequest, NextResponse } from "next/server";
import { listPromoContents, getPromoMaxUpdatedAt } from "@/lib/db/queries";

export const runtime = "edge";
export const revalidate = 3600; // 1시간

export async function GET(req: NextRequest) {
  try {
    const lang = req.nextUrl.searchParams.get("lang") === "en" ? "en" : "ko";

    // The old English validator was derived from Korean rows as well.
    // Return a fresh filtered body for legacy English clients. The CDN
    // still caches by language. A single read is enough on this path.
    if (lang === "en") {
      const rows = await listPromoContents(true);
      const items = publicPromos(rows, lang);
      const latest = Math.max(0, ...rows.filter(hasEnglishPromo)
        .map(row => new Date(row.updated_at).getTime()).filter(Number.isFinite));
      const updatedAt = latest ? new Date(latest).toISOString() : null;
      return NextResponse.json({ items, updatedAt }, {
        headers: { "Cache-Control": "public, max-age=3600, s-maxage=3600" },
      });
    }

    // If-Modified-Since 체크
    const ifModifiedSince = req.headers.get("if-modified-since");
    const maxUpdatedAt = await getPromoMaxUpdatedAt();

    if (ifModifiedSince && maxUpdatedAt) {
      const clientDate = new Date(ifModifiedSince).getTime();
      const serverDate = new Date(maxUpdatedAt).getTime();
      if (!isNaN(clientDate) && serverDate <= clientDate) {
        return new NextResponse(null, { status: 304 });
      }
    }

    const rows = await listPromoContents(true);

    const items = publicPromos(rows, lang);

    const headers: Record<string, string> = {
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    };
    if (maxUpdatedAt) {
      headers["Last-Modified"] = new Date(maxUpdatedAt).toUTCString();
    }

    return NextResponse.json(
      { items, updatedAt: maxUpdatedAt },
      { headers }
    );
  } catch (err) {
    console.error("[/api/v1/promos][GET]", apiFailureKind(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
