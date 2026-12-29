import { createHmac } from "node:crypto";
import { getActiveManualKeywordIds, recordKeywordViews } from "@/lib/db/queries";
import { isManualKeywordId } from "@/lib/manual-keywords";

const VIEW_BUCKET_MS = 60 * 60 * 1000;
const MAX_KEYWORD_IDS = 20;
const KEYWORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-vercel-forwarded-for")
    ?? request.headers.get("x-forwarded-for")
    ?? "";
  return forwarded.split(",")[0].trim() || "unknown";
}

function getViewerHash(request: Request): string | null {
  const secret = process.env.VIEW_EVENT_HMAC_SECRET?.trim();
  if (!secret) return null;

  // 네트워크 식별자는 메모리/DB 어디에도 원문으로 남기지 않는다.
  const fingerprint = `${getClientIp(request)}\n${request.headers.get("user-agent") ?? ""}`;
  return createHmac("sha256", secret).update(fingerprint).digest("hex");
}

function currentBucket(): Date {
  return new Date(Math.floor(Date.now() / VIEW_BUCKET_MS) * VIEW_BUCKET_MS);
}

export function normalizeKeywordIds(ids: unknown[]): string[] {
  return [
    ...new Set(
      ids
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => KEYWORD_ID_PATTERN.test(id)),
    ),
  ].slice(0, MAX_KEYWORD_IDS);
}

export async function trackKeywordViews(
  request: Request,
  keywordIds: string[],
): Promise<{ counted: number; valid: string[]; trackingEnabled: boolean }> {
  const viewerHash = getViewerHash(request);
  const ids = normalizeKeywordIds(keywordIds);
  const active = ids.some(isManualKeywordId) ? await getActiveManualKeywordIds("realtime") : null;
  const visible = active ? ids.filter((id) => !isManualKeywordId(id) || active.has(id)) : ids;
  const results = await recordKeywordViews(visible, viewerHash, currentBucket());
  return {
    counted: results.filter((row) => row.counted).length,
    valid: results.map((row) => row.keyword_id),
    trackingEnabled: Boolean(viewerHash),
  };
}
