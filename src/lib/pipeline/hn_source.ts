import { setTimeout as wait } from "node:timers/promises";
import { publicHttpUrl, readLimitedBody } from "@/lib/safe-fetch";
import { diagnosticFailure, recordDiagnostic } from "./diagnostics";
import { buildDynamicTerms } from "./dynamic_query";
import type { RssItem } from "./rss";
import { collectParts, type SourceReport, type SourceSample } from "./source_report";

type Section = "front_page" | "show_hn" | "story";

function words(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Algolia는 기본적으로 모든 단어의 일치를 요구한다. 넓게 가져온 뒤 글 제목에서
// 원래 주제 단위로 다시 확인한다. 여러 단어 중 'Lab' 하나만 나온 글은 제외한다.
function topicSearch(terms: readonly string[]) {
  const topics = [...new Set(terms.map(words).filter(Boolean))];
  // "AI Gateway"는 이미 "AI"만으로 찾을 수 있다. "Gateway"까지 단독
  // 검색어가 되면 무관한 글이 최신 100건의 자리를 차지한다.
  const anchors = new Set<string>();
  for (const topic of topics) {
    const parts = topic.split(" ");
    if (parts.length > 1 && parts.some((part) => topics.includes(part))) continue;
    const longest = parts.reduce((best, text) => text.length > best.length ? text : best);
    anchors.add(longest);
    if (longest === "llm") anchors.add("llms");
  }
  let query = "";
  for (const anchor of anchors) {
    const combined = query ? query + " " + anchor : anchor;
    if (Buffer.byteLength(combined) > 512) continue;
    query = combined;
  }
  if (!query) throw new Error("Empty Hacker News query");
  // words() 결과에는 문자·숫자·공백만 남아 정규식 특수 문자가 없다.
  const patterns = topics.map((topic) => {
    const token = topic === "llm" ? "llms?" : topic;
    const boundary = topic === "gpt" ? "(?![a-z])" : "(?![a-z0-9])";
    return new RegExp(`(?<![a-z0-9])${token}${boundary}`);
  });
  return {
    params: {
      query, optionalWords: query, restrictSearchableAttributes: "title",
      typoTolerance: "false", queryType: "prefixNone",
    },
    matches: (title: string) => {
      const normalized = words(title);
      return patterns.some((pattern) => pattern.test(normalized));
    },
  };
}

async function requestHits(url: URL, sample: SourceSample, takeRetry: () => boolean): Promise<unknown[]> {
  // 재시도를 포함해 한 경로의 HTTP 대기는 기존 10초 이내로 제한한다.
  const deadline = AbortSignal.timeout(10_000);
  for (let attempt = 0; ; attempt++) {
    const signal = deadline;
    sample.attempts = attempt + 1;
    signal.throwIfAborted();
    try {
      const res = await fetch(url, { signal, redirect: "error", cache: "no-store" });
      sample.http = res.status;
      if (res.ok) {
        const body = await readLimitedBody(res, 1024 * 1024);
        let parsed: { hits?: unknown };
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          // 외부 오류 문서 내용이 JSON 파싱 예외에 섞여 로그로 넘어가지 않게 한다.
          throw new Error("Invalid Hacker News response");
        }
        if (!Array.isArray(parsed?.hits)) throw new Error("Invalid Hacker News response");
        return parsed.hits;
      }
      await res.body?.cancel().catch(() => {});
      if (attempt || res.headers.has("retry-after") || ![502, 503, 504].includes(res.status) || !takeRetry()) {
        throw new Error(`HTTP ${res.status}`);
      }
      recordDiagnostic("hn_retry", "http_error");
    } catch (error) {
      if (attempt || deadline.aborted || diagnosticFailure(error) !== "timeout" || !takeRetry()) throw error;
      recordDiagnostic("hn_retry", "timeout");
    }
    await wait(100, undefined, { signal: deadline });
  }
}

function counter(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

async function collectSection(
  section: Section, since: number, now: number, sample: SourceSample, takeRetry: () => boolean,
  topics?: ReturnType<typeof topicSearch>
): Promise<RssItem[]> {
  const front = section === "front_page";
  const limit = front ? 30 : section === "show_hn" ? 20 : 100;
  const url = new URL("https://hn.algolia.com/api/v1/" + (front ? "search" : "search_by_date"));
  url.search = new URLSearchParams({
    tags: section, hitsPerPage: String(limit),
    attributesToRetrieve: "title,url,created_at_i,points,num_comments", attributesToHighlight: "[]",
    ...topics?.params,
  }).toString();
  if (!front) {
    url.searchParams.set("numericFilters", `created_at_i>${since}` + (section === "show_hn" ? ",points>=30" : ""));
  }

  const hits = await requestHits(url, sample, takeRetry);
  sample.raw = hits.length;
  sample.dated = 0;
  const items: RssItem[] = [];
  for (const raw of hits.slice(0, limit)) {
    if (!raw || typeof raw !== "object") continue;
    const hit = raw as Record<string, unknown>;
    const title = typeof hit.title === "string" ? hit.title.trim() : "";
    const created = counter(hit.created_at_i);
    if (!title || created <= since || created > now || typeof hit.url !== "string") continue;
    sample.dated++;
    if (topics && !topics.matches(title)) continue;
    const score = counter(hit.points);
    if (section === "show_hn" && score < 30) continue;
    let link: URL;
    try {
      link = publicHttpUrl(hit.url);
    } catch {
      continue;
    }
    items.push({
      title, link: link.href, publishedAt: new Date(created * 1000), summary: "",
      sourceDomain: link.hostname.replace(/^www\./, ""),
      feedTitle: front ? "HackerNews FrontPage" : section === "show_hn" ? "Show HN (AI/Dev)" : "HackerNews",
      tier: front ? "P1_CONTEXT" : "COMMUNITY",
      lang: "en",
      engagement: hit.points != null || hit.num_comments != null
        ? { score, comments: counter(hit.num_comments) }
        : undefined,
    });
  }
  recordDiagnostic("hn_" + section, items.length ? "ok" : "empty", {
    inputCount: hits.length, outputCount: items.length, droppedCount: hits.length - items.length,
  });
  return items;
}

export async function collectHnItems(
  windowHours = 72, loadTerms: () => Promise<readonly string[]> = buildDynamicTerms
): Promise<SourceReport> {
  const now = Math.floor(Date.now() / 1000);
  const since = now - windowHours * 3600;
  // Reserve each normal request up front. Only a skipped search can free a retry.
  let topics: ReturnType<typeof topicSearch> | undefined;
  try {
    topics = topicSearch(await loadTerms());
  } catch {
    recordDiagnostic("hn_search", "skipped");
  }
  let spare = topics ? 0 : 1;
  const takeRetry = () => {
    if (!spare) return false;
    spare--;
    return true;
  };
  return collectParts([
    { name: "front page", healthKey: "hn:front", collect: sample => collectSection("front_page", since, now, sample, takeRetry) },
    { name: "Show HN", healthKey: "hn:show", collect: sample => collectSection("show_hn", since, now, sample, takeRetry) },
    { name: "search", healthKey: "hn:search", collect: async sample => {
      if (!topics) throw new Error("Missing Hacker News search terms");
      return collectSection("story", since, now, sample, takeRetry, topics);
    } },
  ]);
}
