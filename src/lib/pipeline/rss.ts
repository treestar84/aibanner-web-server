import { publicHttpUrl, safeFetchBytes } from "../safe-fetch";
import Parser from "rss-parser";
import type { KeywordBoostSource } from "./keyword_boost_policy";
import { collectParts, type SourceReport, type SourceSample } from "./source_report";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RssFeedConfig {
  keywordBoostSource?: KeywordBoostSource;
  url: string;
  title: string;
  tier: "P0_CURATED" | "P1_CONTEXT" | "P2_RAW" | "COMMUNITY";
  lang?: "ko" | "en" | "ja" | "zh" | "other";
  /** Source-local offset for timezone-free numeric timestamps only. */
  assumedTimezoneOffset?: string;
}

export interface RssRankingSignal {
  sourceKey: string;
  authorityOverride?: number;
  domainBonus?: number;
  rank?: number | null;
}

export interface RssEngagement {
  score: number;      // upvotes, points, stars
  comments: number;   // comment count
}

export interface RssItem {
  keywordBoostSource?: KeywordBoostSource;
  title: string;
  link: string;
  publishedAt: Date;
  summary: string;
  sourceDomain: string;
  feedTitle: string;
  tier: RssFeedConfig["tier"];
  lang: string;
  rankingSignals?: RssRankingSignal[];
  engagement?: RssEngagement;
}

// ─── RSS Feed list (AI-focused) ───────────────────────────────────────────────

export const RSS_FEEDS: RssFeedConfig[] = [
  // 관심도 보강 전용. 키워드 생성·사건 근거·공개 출처에는 사용하지 않는다.
  { url: "https://fiv.co.kr/feed.xml", title: "5분 AI 뉴스", tier: "P2_RAW", lang: "ko", keywordBoostSource: "fiv" },
  // ── P0_CURATED: 공식 블로그 + 고품질 큐레이션 ─────────────────────────────
  { url: "https://openai.com/blog/rss.xml", title: "OpenAI Blog", tier: "P0_CURATED", lang: "en" },
  // Anthropic 공식 RSS는 2026 들어 제거됨. 직접적 대체 없음.
  // (안ROPIC 발표는 simonwillison.net 등 큐레이션 피드를 통해 우회 수집)
  { url: "https://huggingface.co/blog/feed.xml", title: "HuggingFace Blog", tier: "P0_CURATED", lang: "en" },
  // Google 공식 AI 제품/정책/리서치 발표 채널. PR 성격이 있어 P1에서 맥락 신호로 사용한다.
  { url: "https://blog.google/technology/ai/rss/", title: "Google AI (The Keyword)", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://bullrich.dev/tldr-rss/ai.rss", title: "TLDR AI", tier: "P0_CURATED", lang: "en" },
  // 리서치 페이퍼 (일간 AI 논문)
  { url: "https://papers.takara.ai/api/feed", title: "HF Daily Papers (Takara)", tier: "P0_CURATED", lang: "en" },
  // 뉴스레터 (큐레이션)
  { url: "https://www.bensbites.com/feed", title: "Ben's Bites", tier: "P0_CURATED", lang: "en" },
  // 개발 플랫폼 공식 블로그
  { url: "https://github.blog/feed/", title: "GitHub Blog", tier: "P0_CURATED", lang: "en" },
  // 바이브코딩 에디터 / 배포 플랫폼 changelog (audit-A#L205-220)
  { url: "https://zed.dev/blog.rss", title: "Zed Blog", tier: "P0_CURATED", lang: "en" },
  { url: "https://blog.replit.com/feed.xml", title: "Replit Blog", tier: "P0_CURATED", lang: "en" },
  // Vercel Changelog 자체 RSS 폐지 → vercel.com/atom (Vercel Blog) 단일 채널로 흡수
  // 한국 기술 블로그 (audit-A#L259-265)
  { url: "https://toss.tech/rss.xml", title: "토스 기술 블로그", tier: "P0_CURATED", lang: "ko" },
  // 우아한형제들 RSS는 2026 들어 Cloudflare WAF가 모든 자동화 클라이언트를 403으로 차단.
  // (Node native fetch / curl 동등 헤더 모두 막힘) — 안정적 우회 수단 없어 제거.
  // { url: "https://techblog.woowahan.com/feed/", title: "우아한형제들 기술블로그", tier: "P0_CURATED", lang: "ko" },
  // 추가 한국 매체 (한국어 비중 ≥18% 목표 충족, audit-A 한국 카탈로그)
  { url: "https://d2.naver.com/d2.atom", title: "네이버 D2", tier: "P1_CONTEXT", lang: "ko" },
  { url: "https://tech.kakao.com/feed/", title: "카카오 기술블로그", tier: "P1_CONTEXT", lang: "ko" },
  { url: "https://engineering.linecorp.com/ko/feed/", title: "LINE Engineering", tier: "P1_CONTEXT", lang: "ko" },
  // 요즘IT는 /magazine/rss 가 200 OK로 응답하지만 본문은 SPA HTML(Next.js).
  // RSS endpoint를 사실상 폐지한 상태이며 대체 RSS 없어 제거.
  // { url: "https://yozm.wishket.com/magazine/rss", title: "요즘IT", tier: "P1_CONTEXT", lang: "ko" },

  // ── P1_CONTEXT: AI 뉴스/분석/체인지로그 ───────────────────────────────────
  { url: "https://techcrunch.com/category/artificial-intelligence/feed/", title: "TechCrunch AI", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", title: "The Verge AI", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://arstechnica.com/ai/feed/", title: "Ars Technica AI", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://tensorfeed.ai/feed.xml", title: "TensorFeed", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://simonwillison.net/atom/everything/", title: "Simon Willison", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://www.latent.space/feed", title: "Latent Space", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://newsletter.semianalysis.com/feed", title: "SemiAnalysis", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://lastweekin.ai/feed", title: "Last Week in AI", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://www.interconnects.ai/feed", title: "Interconnects", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://developer.nvidia.com/blog/feed", title: "NVIDIA Technical Blog", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://news.hada.io/rss/news", title: "GeekNews", tier: "P1_CONTEXT", lang: "ko" },
  // P0 → P1 강등 (audit-A#L289-290): 발행 빈도 낮음 / 바이브코딩 직결성 약함
  { url: "https://research.google/blog/rss/", title: "Google Research Blog", tier: "P1_CONTEXT", lang: "en" },
  // 2026-10-25 경쟁 서비스 출처 감사: 공식 연구 발표와 전문 매체를 별도 수집한다.
  { url: "https://deepmind.google/blog/rss.xml", title: "Google DeepMind Blog", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://the-decoder.com/feed/", title: "The Decoder", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://www.technologyreview.com/feed/", title: "MIT Technology Review", tier: "P1_CONTEXT", lang: "en" },
  // 오픈소스/프레임워크 체인지로그
  { url: "https://www.langchain.com/blog/rss.xml", title: "LangChain Blog", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://cursor.com/changelog/rss.xml", title: "Cursor Changelog", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://github.blog/changelog/feed/", title: "GitHub Changelog", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://github.com/crewAIInc/crewAI/releases.atom", title: "CrewAI Releases", tier: "P1_CONTEXT", lang: "en" },
  // 개발자 도구 전문 매체
  { url: "https://lobste.rs/rss", title: "Lobsters", tier: "P1_CONTEXT", lang: "en" },
  { url: "https://changelog.com/feed", title: "Changelog", tier: "P1_CONTEXT", lang: "en" },
  // 제거 (audit-A#L283-286):
  //   - LogRocket Blog (마케팅 콘텐츠 편향)
  //   - Phoronix (리눅스 벤치마크, AI 무관)
  //   - Product Hunt RSS (Product Hunt GraphQL `product_hunt_top_source.ts`와 중복)
  // 앱/에이전트/배포 생태계
  { url: "https://vercel.com/atom", title: "Vercel Blog", tier: "P1_CONTEXT", lang: "en" },
  // 코드 인텔리전스/Cody
  { url: "https://sourcegraph.com/blog/rss.xml", title: "Sourcegraph Blog", tier: "P1_CONTEXT", lang: "en" },
  // AI 실전 분석/교육
  { url: "https://sebastianraschka.com/rss_feed.xml", title: "Sebastian Raschka", tier: "P1_CONTEXT", lang: "en" },
  // 개발자 업계 분석
  { url: "https://newsletter.pragmaticengineer.com/feed", title: "The Pragmatic Engineer", tier: "P1_CONTEXT", lang: "en" },

  // ── P2_RAW: 한국어 AI 뉴스 ────────────────────────────────────────────────
  // 2026-10-25 HTTP/XML/발행일 재검증 완료. 과거 404에 따른 제거를 해제한다.
  { url: "https://www.aitimes.com/rss/allArticle.xml", title: "AI타임스", tier: "P2_RAW", lang: "ko", assumedTimezoneOffset: "+09:00" },
  // 전자신문 AI: 2026-04-09 기준 WAF 차단 → 제거
  { url: "https://feeds.feedburner.com/zdkorea", title: "ZDNet Korea", tier: "P2_RAW", lang: "ko" },

  // ── COMMUNITY: Dev.to, HN (Reddit은 reddit_source.ts에서 JSON API로 수집) ──
  { url: "https://dev.to/feed/tag/ai", title: "Dev.to AI", tier: "COMMUNITY", lang: "en" },
  { url: "https://dev.to/feed/tag/vibecoding", title: "Dev.to Vibe Coding", tier: "COMMUNITY", lang: "en" },
  { url: "https://towardsai.net/feed", title: "Towards AI", tier: "COMMUNITY", lang: "en" },
  // Hacker News 글은 Show HN까지 모두 hn_source.ts가 공식 검색 API로 가져온다.
  // 제거 (2026-12-25): promppy(피드 폐지 410), VentureBeat AI(요청 차단 429),
  // GeekNews Blog(4월 이후 중단), 宝玉(중국어 개인 블로그, 두 달째 새 글 없음),
  // GitHub Trending(글마다 날짜가 없어 한 건도 쓰지 못함)
];

// ─── Parser ───────────────────────────────────────────────────────────────────

// rss-parser는 기본 guid에서 isPermaLink 속성을 제거한다. 원본 속성도 함께 읽는다.
type RssMetadata = { rawGuid?: { $?: { isPermaLink?: string } }[] };
const parser = new Parser<Record<string, unknown>, RssMetadata>({
  customFields: { item: [["guid", "rawGuid", { keepArray: true }]] },
});

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * AI타임스는 KST 시각을 `2026-10-25 17:37:08`처럼 offset 없이 발행한다.
 * 해당 소스의 숫자형 날짜만 보정해 호스트 TZ에 따른 9시간 오차를 막는다.
 * 명시적 offset/RFC 날짜와 다른 소스의 기존 해석은 그대로 유지한다.
 */
export function parseRssPublishedAt(
  raw: string | undefined,
  config: Pick<RssFeedConfig, "assumedTimezoneOffset">
): Date | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || /^\d+$/.test(value)) return null;
  // Date는 2월 30일을 3월로 이월하므로 숫자형 날짜의 달력도 확인한다.
  const calendarDay = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
  if (calendarDay) {
    const day = new Date(calendarDay);
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(calendarDay)) return null;
  }

  const isNaiveNumericTimestamp =
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value);
  const dateText = config.assumedTimezoneOffset && isNaiveNumericTimestamp
    ? `${value.replace(" ", "T")}${config.assumedTimezoneOffset}`
    : value;
  const parsed = new Date(dateText);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// rss-parser의 parseURL 내부 fetch는 우리가 지정한 headers를 일부 호스트에서
// 무시한다(우아한형제들 403, 네이버 D2 406). 직접 fetch + parseString으로 우회.
const FETCH_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept:
    "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
  "Accept-Language": "ko,en;q=0.9",
};

// 일부 피드(요즘IT)는 본문에 unescaped `&` 같은 invalid XML 문자가 섞여 있어
// sax 기반 parser가 깨진다. 가벼운 sanitize로 회복 시도.
function sanitizeXml(xml: string): string {
  // CDATA 블록 보호
  const placeholders: string[] = [];
  const masked = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => {
    placeholders.push(m);
    return `__CDATA_${placeholders.length - 1}__`;
  });
  // 명시적 엔티티 / 숫자 엔티티가 아닌 단독 `&`만 escape
  const fixed = masked.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
  return fixed.replace(/__CDATA_(\d+)__/g, (_, i) => placeholders[Number(i)]);
}

/** 이보다 오래 새 글이 없는 피드는 멈춘 것으로 보고 로그에 남긴다. */
const STALE_FEED_DAYS = 60;

/** 점검 명령과 실제 수집은 다운로드 한도, XML 복구, 유효일·주소 판정을 공유한다. */
export async function downloadRssFeed(url: string, timeoutMs = 8000, fetcher = safeFetchBytes) {
  const started = Date.now();
  const download = (limit: number) => fetcher(url, {
    headers: FETCH_HEADERS, timeoutMs: limit, maxBytes: 5 * 1024 * 1024,
  });
  try {
    return { ...await download(timeoutMs), retried: false };
  } catch (error) {
    // 일시적으로 끊어진 연결만 전체 제한 시간 안에서 한 번 더 시도한다.
    const cause = error instanceof Error ? error.cause : null;
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining < 500 || (code !== "ECONNRESET" && code !== "UND_ERR_SOCKET")) throw error;
    return { ...await download(remaining), retried: true };
  }
}

export async function parseRssFeed(xml: string, config: RssFeedConfig, now = new Date()) {
  let feed: Awaited<ReturnType<typeof parser.parseString>>;
  let sanitized = false;
  try {
    feed = await parser.parseString(xml);
  } catch (error) {
    feed = await parser.parseString(sanitizeXml(xml)).catch(() => {
      throw new Error(`parse failed: ${(error as Error).message}`);
    });
    sanitized = true;
  }

  let missingDateItems = 0;
  let invalidDateItems = 0;
  let futureItems = 0;
  let invalidContentItems = 0;
  let permalinkItems = 0;
  const items: RssItem[] = [];
  for (const item of feed.items) {
    // AI타임스 등은 rss-parser가 호스트 TZ로 변환한 isoDate보다 원본 pubDate를 먼저 쓴다.
    const raw = item.pubDate ?? item.isoDate;
    if (!raw) { missingDateItems++; continue; }
    const publishedAt = parseRssPublishedAt(raw, config);
    if (!publishedAt) { invalidDateItems++; continue; }
    if (publishedAt > now) { futureItems++; continue; }
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const rawLink = typeof item.link === "string" ? item.link.trim() : "";
    // TLDR AI는 일반 link 대신 영구 주소임을 명시한 guid만 준다.
    const permalink = item.rawGuid?.[0]?.$?.isPermaLink === "true" ? item.guid : null;
    const target = rawLink || permalink;
    if (!title || typeof target !== "string") { invalidContentItems++; continue; }
    let link: URL;
    try {
      link = publicHttpUrl(target.trim());
    } catch {
      invalidContentItems++;
      continue;
    }
    if (!rawLink) permalinkItems++;
    const summary = item.contentSnippet ?? item.content ?? item.summary ?? "";
    items.push({
      title,
      link: link.href,
      publishedAt,
      summary: config.keywordBoostSource || typeof summary !== "string" ? "" : summary.slice(0, 500),
      ...(config.keywordBoostSource ? { keywordBoostSource: config.keywordBoostSource } : {}),
      sourceDomain: extractDomain(link.href),
      feedTitle: config.title,
      tier: config.tier,
      lang: config.lang ?? "en",
    });
  }
  return {
    items, sanitized, totalItems: feed.items.length, missingDateItems,
    invalidDateItems, futureItems, invalidContentItems, permalinkItems,
  };
}

async function fetchFeed(config: RssFeedConfig, cutoff: Date, sample: SourceSample): Promise<RssItem[]> {
  const { bytes, status, retried } = await downloadRssFeed(config.url);
  sample.http = status;
  sample.attempts = retried ? 2 : 1;
  if (!bytes.toString("utf8").trim()) {
    sample.emptyDocument = true;
    throw new Error("Empty RSS document");
  }
  const { items, totalItems } = await parseRssFeed(bytes.toString("utf8"), config);
  sample.raw = totalItems;
  sample.dated = items.filter(({ publishedAt }) => publishedAt > cutoff).length;
  if (!items.length) {
    if (totalItems === 0) sample.emptyDocument = true;
    throw new Error(totalItems === 0 ? "feed has no posts" : "no valid dated posts");
  }
  const newest = items.reduce((t, item) => Math.max(t, item.publishedAt.getTime()), 0);
  if (Date.now() - newest > STALE_FEED_DAYS * 86_400_000) {
    throw new Error(`no new post since ${new Date(newest).toISOString().slice(0, 10)}`);
  }
  return items.filter(({ publishedAt }) => publishedAt > cutoff);
}

export async function collectRssItems(
  windowHours = 72,
  feeds: RssFeedConfig[] = RSS_FEEDS
): Promise<SourceReport> {
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  return collectParts(
    feeds.map((feed) => ({ name: feed.title, healthKey: "rss:" + feed.title,
      collect: (sample) => fetchFeed(feed, cutoff, sample) })),
    { concurrency: 10 },
  );
}
