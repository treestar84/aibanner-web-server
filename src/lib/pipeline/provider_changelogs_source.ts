import { safeFetchBytes } from "../safe-fetch";
import type { RssItem } from "./rss";
import { collectParts, type SourceReport, type SourceSample } from "./source_report";

// AI 회사가 문서 사이트에 올리는 공식 변경 기록. RSS는 없지만 같은 글을 마크다운으로도 준다.
// OpenAI 변경 기록에는 날짜가 없어 넣지 않는다. OpenAI 소식은 공식 블로그 RSS로 받는다.

export interface ProviderChangelog {
  readonly provider: string;
  /** 읽을 마크다운 주소 */
  readonly markdownUrl: string;
  /** 사용자에게 보여 줄 문서 주소 */
  readonly pageUrl: string;
}

export const PROVIDER_CHANGELOGS: readonly ProviderChangelog[] = [
  {
    provider: "Claude API",
    markdownUrl: "https://platform.claude.com/docs/en/release-notes/overview.md",
    pageUrl: "https://platform.claude.com/docs/en/release-notes/overview",
  },
  {
    provider: "Gemini API",
    markdownUrl: "https://ai.google.dev/gemini-api/docs/changelog.md.txt",
    pageUrl: "https://ai.google.dev/gemini-api/docs/changelog",
  },
];

const DATE_HEADING =
  /^#{2,4}\s+((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4})\b/;
const LAUNCH = /\b(?:launched|released|introduced|introducing|generally available|now available)\b/i;
const NOT_NEWS = /\b(?:deprecat\w*|retire\w*|shut ?down|billing|invoices?|typo|certificates?)\b/i;
const MAX_TITLE_CHARS = 120;

/** 날짜만 적힌 글이라 정확한 시각을 모른다. 미국 회사가 주로 발표하는 낮 시간으로 본다. */
const ANNOUNCEMENT_HOUR_UTC = 18;

export function parseChangelogMarkdown(
  markdown: string,
  changelog: ProviderChangelog,
  now: Date,
  metrics?: { sample: SourceSample; cutoff: Date },
): RssItem[] {
  const entries: Array<{ publishedAt: Date; lines: string[] }> = [];
  let publishedAt: Date | null = null;
  let current: string[] | null = null;

  for (const line of markdown.split("\n")) {
    const heading = line.match(DATE_HEADING);
    if (heading) {
      const day = Date.parse(`${heading[1]} UTC`);
      publishedAt = Number.isNaN(day) || day > now.getTime()
        ? null
        : new Date(Math.min(now.getTime(), day + ANNOUNCEMENT_HOUR_UTC * 3_600_000));
      current = null;
    } else if (publishedAt && /^[*-]\s+/.test(line)) {
      current = [line.replace(/^[*-]\s+/, "")];
      entries.push({ publishedAt, lines: current });
    } else if (/^\s+\S/.test(line)) {
      current?.push(line.trim());
    } else if (line.trim()) {
      current = null;
    }
  }

  if (metrics) {
    metrics.sample.raw = entries.length;
    metrics.sample.dated = entries.filter(entry => entry.publishedAt > metrics.cutoff).length;
  }
  return entries.flatMap((entry) => {
    const markdownText = entry.lines.join(" ");
    const lead = markdownText.match(/^\*\*(.+?)\*\*/)?.[1];
    const text = plainText(markdownText);
    const sentence = text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
    if (!LAUNCH.test(lead ? text : sentence) || NOT_NEWS.test(lead ? plainText(lead) : sentence)) return [];

    const headline = shorten(lead ? plainText(lead) : sentence.replace(/\.$/, ""));
    return [{
      title: `${changelog.provider}: ${headline}`,
      // 한 문서에 여러 소식이 있어, 해당 문장으로 바로 이동하는 주소를 쓴다.
      link: `${changelog.pageUrl}#:~:text=${encodeURIComponent(headline.split(" ").slice(0, 6).join(" ")).replace(/-/g, "%2D")}`,
      publishedAt: entry.publishedAt,
      summary: text.slice(0, 500),
      sourceDomain: new URL(changelog.pageUrl).hostname,
      feedTitle: `${changelog.provider} Release Notes`,
      tier: "P1_CONTEXT" as const,
      lang: "en",
    }];
  });
}

function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s*\(`[^`]*`\)/g, "")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function shorten(text: string): string {
  if (text.length <= MAX_TITLE_CHARS) return text;
  return `${text.slice(0, MAX_TITLE_CHARS).replace(/\s+\S*$/, "").replace(/[,;:]$/, "")}…`;
}

export async function collectProviderChangelogItems(
  windowHours = 72,
  fetcher: typeof safeFetchBytes = safeFetchBytes,
  now = new Date()
): Promise<SourceReport> {
  const cutoff = new Date(now.getTime() - windowHours * 3_600_000);
  return collectParts(
    PROVIDER_CHANGELOGS.map((changelog) => ({
      name: changelog.provider, healthKey: "changelog:" + changelog.provider,
      collect: async (sample) => {
        const { bytes, status } = await fetcher(changelog.markdownUrl, {
          maxBytes: 1024 * 1024, timeoutMs: 10_000, contentTypes: ["text/markdown", "text/plain"],
        });
        sample.http = status;
        const markdown = bytes.toString("utf8");
        if (!markdown.trim()) sample.emptyDocument = true;
        const items = parseChangelogMarkdown(markdown, changelog, now, { sample, cutoff });
        if (!sample.raw) throw new Error("no dated entries found");
        return items.filter((item) => item.publishedAt > cutoff);
      },
    }))
  );
}
