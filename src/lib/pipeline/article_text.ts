import { removeElement, textContent } from "domutils";
import { safeFetchBytes } from "../safe-fetch";
import { findElements, parseHtml } from "./html_page";

const FETCH_TIMEOUT_MS = 6_000;
const MIN_ARTICLE_CHARS = 300;
const MIN_LINE_CHARS = 25;
const MIN_HEADING_CHARS = 8;
const NOISE_SELECTOR =
  "script, style, noscript, template, svg, iframe, form, button, nav, header, footer, aside, dialog, " +
  "[aria-hidden='true'], [hidden], [role='navigation'], [role='complementary'], [class*='cookie'], [class*='newsletter'], [class*='related']";
const BODY_SELECTORS = ["[itemprop='articleBody']", "article", "main", "[role='main']"];
const TEXT_SELECTOR = "h1, h2, h3, p, li, blockquote, pre, td";

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 기사 페이지에서 본문만 뽑는다. 메뉴나 "더 보기" 같은 짧은 조각은 버린다. 본문이 없으면 null. */
export function extractArticleText(html: string): string | null {
  const document = parseHtml(html);
  for (const element of findElements(NOISE_SELECTOR, document)) removeElement(element);

  // 좁은 범위부터 본다. 앞에서 본문을 찾으면 뒤의 넓은 범위는 보지 않는다.
  for (const roots of [...BODY_SELECTORS.map((selector) => findElements(selector, document)), [document]]) {
    let best = "";
    for (const root of roots) {
      const picked = new Set<unknown>();
      const lines: string[] = [];
      for (const element of findElements(TEXT_SELECTOR, root.children)) {
        // 목록 안의 문단처럼 겹쳐 있는 글은 바깥쪽에서 한 번만 읽는다.
        let parent = element.parent;
        while (parent && !picked.has(parent)) parent = parent.parent;
        if (parent) continue;
        picked.add(element);
        const line = normalize(textContent(element));
        const minChars = element.name.startsWith("h") ? MIN_HEADING_CHARS : MIN_LINE_CHARS;
        if (line.length >= minChars && line !== lines[lines.length - 1]) lines.push(line);
      }
      const text = lines.join("\n");
      if (text.length > best.length) best = text;
    }
    if (best.length >= MIN_ARTICLE_CHARS) return best;
  }
  return null;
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
