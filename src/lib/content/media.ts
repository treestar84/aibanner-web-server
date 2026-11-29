import { safeFetchBytes } from "../safe-fetch";
import sharp from "sharp";
import { zipSync, strToU8 } from "fflate";
import { hashBytes, stableJson, type ContentCore } from "./contract";

function allowedImage(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password)
      return false;
    const hosts = new Set([
      "i.ytimg.com",
      "img.youtube.com",
      "images.unsplash.com",
      ...(process.env.CONTENT_IMAGE_HOSTS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ]);
    return (
      hosts.has(url.hostname) ||
      url.hostname.endsWith(".public.blob.vercel-storage.com")
    );
  } catch {
    return false;
  }
}
function collectImageUrls(core: ContentCore) {
  const thumbs: string[] = [];
  const representatives: string[] = [];
  for (const name of ["trends", "community", "youtube", "hotTopics"]) {
    const data = core.sections[name]?.data;
    if (!data) continue;
    const items = (
      name === "community"
        ? Object.values(data.objects as Record<string, unknown>)
        : name === "hotTopics"
          ? data.topics
          : data.items
    ) as Record<string, unknown>[];
    for (const item of items ?? []) {
      const source = item.topSource as Record<string, unknown> | null;
      const raw =
        item.thumbnailUrl ||
        item.image_url ||
        item.imageUrl ||
        source?.imageUrl;
      if (typeof raw === "string" && allowedImage(raw)) {
        thumbs.push(raw);
        if (name !== "youtube") representatives.push(raw);
      }
    }
  }
  return {
    thumbs: [...new Set(thumbs)],
    representatives: [...new Set(representatives)],
  };
}
async function smallImage(
  url: string,
  width: number,
  maxBytes: number,
): Promise<Buffer> {
  const { bytes: input } = await safeFetchBytes(url, {
    timeoutMs: 5000, maxBytes: 2 * 1024 * 1024, contentTypes: ["image/"],
  });
  for (const quality of [70, 50, 35]) {
    const output = await sharp(input, {
      limitInputPixels: 12_000_000,
      animated: false,
    })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
    if (output.length <= maxBytes) return output;
  }
  throw new Error("Image exceeds pack budget");
}
export async function buildMediaPack(core: ContentCore, rich: boolean) {
  const urls = collectImageUrls(core);
  const selected = [
    ...urls.thumbs
      .slice(0, rich ? 40 : 6)
      .map((url) => ({ url, width: 320, max: 30 * 1024 })),
    ...(rich
      ? urls.representatives
          .slice(0, 12)
          .map((url) => ({ url, width: 960, max: 120 * 1024 }))
      : []),
  ];
  const specs = new Map(selected.map((spec) => [spec.url, spec]));
  const map = new Map<string, Buffer>();
  const deadline = Date.now() + 45000;
  for (const spec of specs.values()) {
    if (Date.now() > deadline) break;
    try {
      map.set(spec.url, await smallImage(spec.url, spec.width, spec.max));
    } catch {
      /* optional media */
    }
  }
  const files: Record<string, [Uint8Array, { level: 0; mtime: Date }]> = {};
  const entries = [];
  for (const [url, bytes] of [...map.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const hash = hashBytes(bytes);
    const path = `images/${hash}.webp`;
    files[path] = [
      bytes,
      { level: 0, mtime: new Date("1980-01-01T00:00:00Z") },
    ];
    entries.push({ url, path, sha256: hash, bytes: bytes.length });
  }
  if (!entries.length) return null;
  files["index.json"] = [
    strToU8(stableJson({ schema: 1, entries })),
    { level: 0, mtime: new Date("1980-01-01T00:00:00Z") },
  ];
  const bytes = Buffer.from(zipSync(files));
  return { bytes, sha256: hashBytes(bytes) };
}
