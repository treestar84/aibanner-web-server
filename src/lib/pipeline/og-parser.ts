import { z } from "zod";
import type { Element } from "domhandler";
import { mapWithConcurrency } from "./concurrency";
import { knownPublicationTime } from "./source_publication_time";
import { safeFetchBytes, publicHttpUrl } from "../safe-fetch";
import { findOutermost, parseHtml, readText } from "./html_page";
import { recordDiagnostic, diagnosticFailure, type DiagnosticOutcome } from "./diagnostics";

const DEFAULT_IMAGE = "/images/default-thumbnail.png";
const FETCH_TIMEOUT_MS = 5000;

interface ArticleMetadata {
  imageUrl: string;
  publishedAt: string | null;
}

const dateTime = z.iso.datetime({ offset: true });
const publicationKeys = new Set(["article:published_time", "published_time", "datepublished"]);

function pageIdentity(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.host.replace(/^www\./, "") + url.pathname.replace(/\/$/, "") + url.search;
  } catch {
    return null;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Only head-level schema.org article nodes that explicitly identify this page.
 * Do not follow URLs, nested recommendations, modified dates or list items. */
function articleDates(script: Element, page: string): string[] {
  if (script.attribs.type?.trim().toLowerCase() !== "application/ld+json" || script.attribs.src) return [];
  const text = readText(script, () => false);
  if (text.length > 128 * 1024) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const dates: string[] = [];
  const roots: unknown[] = Array.isArray(data) ? data : [data];
  for (const root of roots.slice(0, 32)) {
    if (!object(root) || typeof root["@context"] !== "string" || !/^https?:\/\/schema\.org\/?$/.test(root["@context"])) continue;
    const nodes: unknown[] = Array.isArray(root["@graph"]) ? root["@graph"] : [root];
    for (const node of nodes.slice(0, 64)) {
      if (!object(node) || typeof node.datePublished !== "string") continue;
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (!types.some(type => ["Article", "NewsArticle", "BlogPosting", "TechArticle"].includes(type))) continue;
      const main = node.mainEntityOfPage;
      const refs: unknown[] = [node.url, object(main) ? main["@id"] : main].filter(ref => ref != null);
      if (!refs.length) refs.push(node["@id"]);
      if (refs.every(ref => typeof ref === "string" && pageIdentity(ref) === page)) dates.push(node.datePublished);
    }
  }
  return dates;
}

/** 원문 자체의 발행 시각만 사용한다. 수정일, 본문 속 다른 글, 로그인 리디렉션은 제외한다. */
function publicationTime(tags: Element[], requested: string, resolved: string): string | null {
  const page = pageIdentity(resolved);
  if (!page || pageIdentity(requested) !== page) return null;
  const times = new Set<string>();
  for (const tag of tags) {
    const parent = tag.parent;
    if (!parent || !("name" in parent) || parent.name !== "head") continue;
    const key = tag.attribs.property ?? tag.attribs.name ?? tag.attribs.itemprop;
    const dates = tag.name === "script" ? articleDates(tag, page)
      : tag.name === "meta" && key && publicationKeys.has(key.trim().toLowerCase()) ? [tag.attribs.content] : [];
    for (const date of dates) {
      const value = date?.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
      if (!value || !dateTime.safeParse(value).success) continue;
      const time = knownPublicationTime(value);
      if (!time) return null;
      times.add(time);
    }
  }
  return times.size === 1 ? [...times][0] : null;
}

export async function extractArticleMetadata(url: string, fetchBytes = safeFetchBytes): Promise<ArticleMetadata> {
  let publishedAt: string | null = null;
  const diagnosticStarted = Date.now();
  const observed = (image: string, outcome: DiagnosticOutcome, maxHttpStatus?: number): ArticleMetadata => {
    recordDiagnostic("image", outcome, { requestCount: 1, durationMs: Date.now() - diagnosticStarted, ...(maxHttpStatus ? { maxHttpStatus } : {}) });
    return { imageUrl: image, publishedAt };
  };
  try {
    const result = await fetchBytes(url, {
      timeoutMs: FETCH_TIMEOUT_MS, maxBytes: 2 * 1024 * 1024,
      contentTypes: ["text/html", "application/xhtml+xml"],
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; AI-Trend-Widget/1.0; +https://aitrendwidget.vercel.app)",
      },
    });
    const html = result.bytes.toString("utf8");
    const tags = findOutermost(parseHtml(html), ({ name }) => name === "meta" || name === "link" || name === "script");
    publishedAt = publicationTime(tags, url, result.url);
    url = result.url;
    // 상대 경로는 리다이렉트가 끝난 문서 기준으로 해석하고, 첫 번째 유효한 후보를 고른다.
    for (const [tagName, outcome] of [["og:image", "og"], ["twitter:image", "twitter"]] as const) {
      for (const tag of tags) {
        if (tag.name !== "meta" || (tag.attribs.property ?? tag.attribs.name)?.toLowerCase() !== tagName) continue;
        const href = tag.attribs.content?.trim();
        const image = resolveImage(href, url);
        if (!image) continue;
        if (href && !/^https?:/i.test(href)) {
          recordDiagnostic("image_candidates", "ok", { relativeImageCandidates: 1 });
        }
        return observed(image, outcome);
      }
    }
    for (const tag of tags) {
      if (tag.name !== "link" || !tag.attribs.rel?.toLowerCase().split(/\s+/).includes("icon")) continue;
      const icon = resolveImage(tag.attribs.href?.trim(), url);
      if (icon) return observed(icon, "favicon");
    }

    return observed(DEFAULT_IMAGE, "default");
  } catch (error) {
    return observed(DEFAULT_IMAGE, diagnosticFailure(error));
  }
}

function resolveImage(href: string | undefined, base: string): string | null {
  if (!href || href.startsWith("#") || /^(?:null|undefined)$/i.test(href)) return null;
  try {
    const image = publicHttpUrl(new URL(href, base).href);
    return image.href === base ? null : image.href;
  } catch {
    return null;
  }
}

export async function extractOgImage(url: string, fetchBytes = safeFetchBytes): Promise<string> {
  return (await extractArticleMetadata(url, fetchBytes)).imageUrl;
}

export async function batchExtractArticleMetadata(
  urls: readonly string[], concurrency = 5, fetchBytes = safeFetchBytes,
): Promise<Map<string, ArticleMetadata>> {
  const unique = [...new Set(urls)];
  const results = await mapWithConcurrency(unique, concurrency, (url) => extractArticleMetadata(url, fetchBytes));
  const byUrl = new Map<string, ArticleMetadata>();
  results.forEach((result, i) => {
    if (result.status === "fulfilled") byUrl.set(unique[i], result.value);
  });
  return byUrl;
}
