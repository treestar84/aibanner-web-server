import { randomUUID } from "node:crypto";
import { del, put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { ALLOWED_MIME_TYPES, MAX_FILE_SIZE_BYTES, normalizeImage } from "./image-validation";
import { uploadResourceGuardsEnabled } from "./deferred-rollout";
import { linkedBlobStoreId } from "./blob-image-url";
import { readLimitedBody } from "./safe-fetch";

type UploadStorage = {
  configured(prefix: "community-posts" | "expert-picks"): boolean;
  save(path: string, image: Buffer): Promise<{ url: string }>;
};
const blobStorage: UploadStorage = {
  // Reject missing local configuration before a community photo can become an orphan.
  configured: prefix => Boolean(linkedBlobStoreId()
    || (prefix === "expert-picks" && process.env.BLOB_READ_WRITE_TOKEN)),
  save: (path, image) => put(path, image, { access: "public", contentType: "image/webp" }),
};

// Authentication remains at the route boundary.
export async function uploadImage(
  req: Request,
  prefix: "community-posts" | "expert-picks",
  storage: UploadStorage = blobStorage,
  owner = `admin:${prefix}`,
  reserveStorage?: (bytes: number) => Promise<boolean>,
): Promise<NextResponse> {
  if (!storage.configured(prefix)) return NextResponse.json(
    { error: "Image storage is not configured on server" }, { status: 503 },
  );
  let bytes: Buffer;
  try { bytes = await readLimitedBody(req, MAX_FILE_SIZE_BYTES + 64 * 1024); }
  catch { return NextResponse.json({ error: "Image exceeds 4MB limit", code: "IMAGE_TOO_LARGE" }, { status: 413 }); }
  let file: File;
  try {
    const form = await new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": req.headers.get("content-type") ?? "" },
    }).formData();
    const part = form.get("file");
    if (!(part instanceof File) || !ALLOWED_MIME_TYPES.includes(part.type)) {
      return NextResponse.json({ error: "Unsupported image type", code: "INVALID_IMAGE" }, { status: 400 });
    }
    if (part.size > MAX_FILE_SIZE_BYTES) return NextResponse.json(
      { error: "Image exceeds 4MB limit", code: "IMAGE_TOO_LARGE" }, { status: 413 },
    );
    file = part;
  } catch { return NextResponse.json({ error: "Choose a valid JPEG, PNG, WebP or GIF under 4MB", code: "INVALID_IMAGE" }, { status: 400 }); }
  const guarded = uploadResourceGuardsEnabled();
  if (guarded) {
    try {
      const { configuredLimit, reserveBudget } = await import("./db/resource-guards");
      if (!(await reserveBudget(`upload:${owner}`, configuredLimit("UPLOAD_PER_OWNER_DAILY_LIMIT", 20))) ||
          !(await reserveBudget("upload:global", configuredLimit("UPLOAD_DAILY_LIMIT", 500)))) {
        return NextResponse.json({ error: "Image upload limit reached" }, {
          status: 429,
          headers: { "Retry-After": "3600" },
        });
      }
    } catch {
      return NextResponse.json({ error: "Image upload temporarily unavailable" }, { status: 503 });
    }
  }
  let image: Buffer;
  try {
    image = await normalizeImage(Buffer.from(await file.arrayBuffer()));
  } catch {
    return NextResponse.json({ error: "Choose a valid JPEG, PNG, WebP or GIF under 4MB", code: "INVALID_IMAGE" }, { status: 400 });
  }
  try {
    if (reserveStorage && !(await reserveStorage(image.length))) {
      const now = new Date();
      const resetAt = now.setUTCHours(24, 0, 0, 0);
      const secondsUntilReset = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
      return NextResponse.json(
        { error: "Image upload limit reached", code: "UPLOAD_LIMIT" },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(secondsUntilReset) } },
      );
    }
    const blob = await storage.save(`${prefix}/${randomUUID()}.webp`, image);
    if (guarded) {
      try {
        const { sql } = await import("./db/client");
        await sql`INSERT INTO uploaded_images (url, owner, bytes) VALUES (${blob.url}, ${owner}, ${image.length})`;
      } catch (error) {
        await del(blob.url).catch(() => {});
        throw error;
      }
    }
    return NextResponse.json({ ok: true, imageUrl: blob.url });
  } catch {
    return NextResponse.json({ error: "Image upload temporarily unavailable" }, { status: 503 });
  }
}


export async function ownsUploadedImage(url: string, owner: string): Promise<boolean> {
  const { sql } = await import("./db/client");
  const rows = await sql`
    SELECT 1 FROM uploaded_images WHERE url = ${url} AND owner = ${owner}
    UNION ALL
    SELECT 1 FROM expert_picks WHERE image_url = ${url} AND author_device_id = ${owner}
    LIMIT 1
  `;
  return rows.length > 0;
}
