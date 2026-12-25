import type { Document, Element } from "domhandler";
import { safeFetchBytes } from "../safe-fetch";
import { findOutermost, parseHtml, readText } from "./html_page";

const FETCH_TIMEOUT_MS = 6_000;
const MIN_ARTICLE_CHARS = 300;
const MIN_LINE_CHARS = 25;
const MIN_HEADING_CHARS = 8;
const NOISE_TAGS = new Set([
  "script", "style", "noscript", "template", "svg", "iframe", "form", "button", "nav", "header", "footer", "aside", "dialog",
]);
const NOISE_ROLES = new Set(["navigation", "complementary"]);
const NOISE_CLASS_RE = /cookie|newsletter|related/;
const TEXT_TAGS = new Set(["h1", "h2", "h3", "p", "li", "blockquote", "pre", "td"]);
const BODY_TESTS: ReadonlyArray<(element: Element) => boolean> = [
  (element) => element.attribs.itemprop === "articleBody",
  (element) => element.name === "article",
  (element) => element.name === "main",
  (element) => element.attribs.role === "main",
];

function isNoise({ name, attribs }: Element): boolean {
  return (
    NOISE_TAGS.has(name) ||
    attribs.hidden !== undefined ||
    attribs["aria-hidden"] === "true" ||
    NOISE_ROLES.has(attribs.role) ||
    NOISE_CLASS_RE.test(attribs.class ?? "")
  );
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function readLines(root: Document | Element): string {
  const lines: string[] = [];
  for (const element of findOutermost(root, ({ name }) => TEXT_TAGS.has(name), isNoise)) {
    const line = normalize(readText(element, isNoise));
    const minChars = element.name.startsWith("h") ? MIN_HEADING_CHARS : MIN_LINE_CHARS;
    if (line.length >= minChars && line !== lines[lines.length - 1]) lines.push(line);
  }
  return lines.join("\n");
}

/** 기사 페이지에서 본문만 뽑는다. 메뉴나 "더 보기" 같은 짧은 조각은 버린다. 본문이 없으면 null. */
export function extractArticleText(html: string): string | null {
  const document = parseHtml(html);
  // 좁은 범위부터 본다. 앞에서 본문을 찾으면 뒤의 넓은 범위는 보지 않는다.
  for (const isBody of BODY_TESTS) {
    let best = "";
    for (const root of findOutermost(document, isBody, isNoise)) {
      const text = readLines(root);
      if (text.length > best.length) best = text;
    }
    if (best.length >= MIN_ARTICLE_CHARS) return best;
  }
  const text = readLines(document);
  return text.length >= MIN_ARTICLE_CHARS ? text : null;
}

/** 기사 페이지를 직접 읽는다. 요금이 없다. 막혀 있거나 본문이 없으면 null. */
export async function fetchArticleText(
  url: string,
  maxChars: number,
  fetchBytes = safeFetchBytes
): Promise<string | null> {
  try {
    const { bytes } = await fetchBytes(url, {
      timeoutMs: FETCH_TIMEOUT_MS,
      maxBytes: 2 * 1024 * 1024,
      contentTypes: ["text/html", "application/xhtml+xml"],
      headers: { "User-Agent": "Mozilla/5.0 (compatible; AI-Trend-Widget/1.0; +https://aitrendwidget.vercel.app)" },
    });
    return extractArticleText(bytes.toString("utf8"))?.slice(0, maxChars) ?? null;
  } catch {
    return null;
  }
}
