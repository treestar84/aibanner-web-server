import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

export interface ContentSection {
  revision: string;
  sourcePublishedAt: string;
  status: "fresh" | "carried";
  data: Record<string, unknown>;
}
export interface ContentCore {
  schema: 1;
  lang: "ko" | "en";
  sections: Record<string, ContentSection>;
}
export interface ContentManifest {
  schema: 1;
  lang: "ko" | "en";
  publishGeneration: string;
  publishedAt: string;
  nextExpectedAt: string;
  scheduleUtc?: string[];
  core: { path: string; sha256: string; bytes: number; encoding: "gzip" };
  sections: Record<string, Omit<ContentSection, "data">>;
  olderCommunity?: {
    path: string;
    sha256: string;
    bytes: number;
    encoding: "gzip";
  };
  media?: Record<
    string,
    { path: string; sha256: string; bytes: number; encoding: "zip" }
  >;
}
export function stableJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function hashBytes(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}
export function makeSection(
  data: Record<string, unknown>,
  sourcePublishedAt: string | Date,
): ContentSection {
  const publicationDate = new Date(sourcePublishedAt);
  if (!Number.isFinite(publicationDate.getTime()))
    throw new Error("Invalid source publication time");
  return {
    revision: hashBytes(stableJson(data)),
    sourcePublishedAt: publicationDate.toISOString(),
    status: "fresh",
    data,
  };
}
export function packCore(core: ContentCore): { bytes: Buffer; sha256: string } {
  const json = stableJson(core);
  if (Buffer.byteLength(json) > 4 * 1024 * 1024)
    throw new Error("Decoded core exceeds limit");
  const bytes = gzipSync(json, { level: 9 });
  if (bytes.length > 1024 * 1024) throw new Error("Encoded core exceeds limit");
  return { bytes, sha256: hashBytes(bytes) };
}
export function validatePackedCore(
  bytes: Buffer,
  expectedHash: string,
): ContentCore {
  if (bytes.length > 1024 * 1024 || hashBytes(bytes) !== expectedHash)
    throw new Error("Invalid core checksum");
  const core = JSON.parse(
    gunzipSync(bytes, { maxOutputLength: 4 * 1024 * 1024 }).toString(),
  ) as ContentCore;
  if (core.schema !== 1 || !["ko", "en"].includes(core.lang))
    throw new Error("Invalid core schema");
  for (const name of ["trends", "details", "community", "youtube"])
    if (!core.sections[name]) throw new Error(`Missing section ${name}`);
  const trends = core.sections.trends.data.items as { id: string }[];
  if (!Array.isArray(trends) || trends.length === 0 || trends.length > 10)
    throw new Error("Invalid trends count");
  for (const item of trends)
    if (!core.sections.details.data[item.id])
      throw new Error("Missing keyword detail");
  if (Object.keys(core.sections.details.data).length > 20)
    throw new Error("Too many keyword details");
  const community = core.sections.community.data as {
    objects: Record<string, unknown>;
    indexes: Record<string, number[]>;
  };
  if (Object.keys(community.objects).length > 120)
    throw new Error("Too many community objects");
  for (const ids of Object.values(community.indexes))
    for (const id of ids)
      if (!community.objects[String(id)])
        throw new Error("Dangling community reference");
  return core;
}
