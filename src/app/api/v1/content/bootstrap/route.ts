import { contentBundlesEnabled } from "@/lib/deferred-rollout";
import { NextRequest, NextResponse } from "next/server";
import { head } from "@vercel/blob";
export const runtime = "nodejs";
export const revalidate = 0;
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  if (!contentBundlesEnabled())
    return NextResponse.json({ enabled: false }, { headers });
  try {
    const lang = req.nextUrl.searchParams.get("lang") === "en" ? "en" : "ko";
    const manifest = await head(`app-content/v1/${lang}/latest.json`);
    return NextResponse.json(
      { enabled: true, schema: 1, manifestUrl: manifest.url },
      { headers },
    );
  } catch {
    return NextResponse.json({ enabled: false }, { headers });
  }
}
