import { readLimitedBody, publicHttpUrl } from "../safe-fetch";
import type { TavilySource } from "./tavily";
import { recordDiagnostic, diagnosticFailure } from "./diagnostics";
import { fetchArticleText } from "./article_text";

// ─── Env helpers ──────────────────────────────────────────────────────────────

function parsePositiveIntEnv(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

const JINA_FULLTEXT_MAX_CHARS = parsePositiveIntEnv(
  process.env.JINA_FULLTEXT_MAX_CHARS,
  6000,
  1000,
  20000
);

// 렌더링이 잘 안 되거나 전문 추출 가치가 낮은 URL/도메인 패턴 (스니펫 폴백이 더 나음)
// `#:~:text=`은 긴 변경 기록 문서의 한 문장을 가리킨다. 통째로 읽으면 다른 소식이 섞인다.
const SKIP_URL_RE = /\.pdf(?:$|\?)|#:~:text=/i;
const SKIP_DOMAIN_RE =
  /(?:^|\.)(?:youtube\.com|youtu\.be|x\.com|twitter\.com|threads\.net|bsky\.app|reddit\.com|producthunt\.com)$/i;

function shouldSkipSource(source: { url: string; domain: string }): boolean {
  return SKIP_URL_RE.test(source.url) || SKIP_DOMAIN_RE.test(source.domain);
}

const MIN_FULLTEXT_CHARS = 300;

// ─── 실패 사유 관측 ────────────────────────────────────────────────────────────

// fetchFullText 자체의 반환 시그니처(string | null)는 바뀌지 않는다.
// 호출측(fetchTopSourceFullTexts)에서 사유별 집계를 위해 내부적으로만 사용하는 타입.
type FullTextFailureReason = "httpErr" | "netErr" | "tooShort" | null;

async function fetchFullTextWithReason(
  url: string
): Promise<{ text: string | null; reason: FullTextFailureReason }> {
  const diagnosticStarted = Date.now();
  try {
    const headers: Record<string, string> = {
      Accept: "text/plain",
      "X-Timeout": "10",
    };
    if (process.env.JINA_API_KEY) {
      headers.Authorization = `Bearer ${process.env.JINA_API_KEY}`;
    }

    publicHttpUrl(url);
    const res = await fetch(`https://r.jina.ai/${url}`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      recordDiagnostic("fulltext", "http_error", { requestCount: 1, maxHttpStatus: res.status, durationMs: Date.now() - diagnosticStarted });
      return { text: null, reason: "httpErr" };
    }

    const raw = (await readLimitedBody(res, 512 * 1024)).toString("utf8");
    if (!raw || !raw.trim()) {
      recordDiagnostic("fulltext", "empty", { requestCount: 1, durationMs: Date.now() - diagnosticStarted });
      return { text: null, reason: "tooShort" };
    }

    const collapsed = raw.replace(/\n{3,}/g, "\n\n").trim();
    if (!collapsed) {
      recordDiagnostic("fulltext", "empty", { requestCount: 1, durationMs: Date.now() - diagnosticStarted });
      return { text: null, reason: "tooShort" };
    }

    recordDiagnostic("fulltext", "ok", { requestCount: 1, durationMs: Date.now() - diagnosticStarted });
    return { text: collapsed.slice(0, JINA_FULLTEXT_MAX_CHARS), reason: null };
  } catch (error) {
    recordDiagnostic("fulltext", diagnosticFailure(error), { requestCount: 1, durationMs: Date.now() - diagnosticStarted });
    return { text: null, reason: "netErr" };
  }
}

// ─── Jina Reader 단건 요청 ──────────────────────────────────────────────────────

/**
 * Jina Reader(r.jina.ai)로 URL의 전문 텍스트를 가져온다.
 * 실패(비-2xx, 빈 본문, 예외)는 항상 null을 반환하며 절대 throw하지 않는다.
 */
export async function fetchFullText(url: string): Promise<string | null> {
  const { text } = await fetchFullTextWithReason(url);
  return text;
}

// ─── 상위 소스 전문 배치 수집 ────────────────────────────────────────────────────

/** 막힌 사이트가 섞여 있어도 필요한 수를 채우도록 몇 개 더 읽어 본다. */
const SPARE_CANDIDATES = 2;

/**
 * 상위 소스의 본문을 maxCount개까지 가져온다. 요금이 없는 직접 읽기를 먼저 하고,
 * 하나도 읽지 못했을 때만 Jina Reader(유료 잔액 사용)를 부른다.
 */
export async function fetchTopSourceFullTexts(
  sources: readonly Pick<TavilySource, "url" | "domain">[],
  maxCount = 2,
  readArticle: typeof fetchArticleText = fetchArticleText
): Promise<Array<{ url: string; domain: string; text: string }>> {
  const readable = sources.filter((source) => !shouldSkipSource(source)).slice(0, maxCount + SPARE_CANDIDATES);
  const direct = await Promise.all(
    readable.map(async ({ url, domain }) => ({
      url,
      domain,
      text: await readArticle(url, JINA_FULLTEXT_MAX_CHARS),
    }))
  );
  const found = direct.filter((entry): entry is typeof entry & { text: string } => entry.text !== null);
  recordDiagnostic("article_text", found.length > 0 ? "ok" : readable.length > 0 ? "empty" : "skipped", {
    requestCount: readable.length, outputCount: found.length,
  });
  if (found.length > 0) return found.slice(0, maxCount);
  return fetchFullTextsViaJina(sources, maxCount);
}

async function fetchFullTextsViaJina(
  sources: readonly Pick<TavilySource, "url" | "domain">[],
  maxCount: number
): Promise<Array<{ url: string; domain: string; text: string }>> {
  if (process.env.JINA_READER_ENABLED === "false") {
    recordDiagnostic("fulltext_selection", "disabled");
    return [];
  }

  const skippedDomainCount = sources.filter((s) => shouldSkipSource(s)).length;
  const candidates = sources
    .filter((s) => !shouldSkipSource(s))
    .slice(0, maxCount);

  if (candidates.length === 0) {
    recordDiagnostic("fulltext_selection", "skipped", { inputCount: sources.length, skippedCount: skippedDomainCount });
    if (sources.length > 0) {
      console.log(
        `[jina] fetched 0/${sources.length} ok (skippedDomain=${skippedDomainCount}, tooShort=0, httpErr=0, netErr=0)`
      );
    }
    return [];
  }

  const results = await Promise.allSettled(
    candidates.map(async (source) => {
      const { text, reason } = await fetchFullTextWithReason(source.url);
      return { url: source.url, domain: source.domain, text, reason };
    })
  );

  const fetched: Array<{ url: string; domain: string; text: string }> = [];
  let tooShort = 0;
  let httpErr = 0;
  let netErr = 0;

  for (const result of results) {
    if (result.status === "fulfilled" && result.value.text && result.value.text.length >= MIN_FULLTEXT_CHARS) {
      fetched.push({
        url: result.value.url,
        domain: result.value.domain,
        text: result.value.text,
      });
      continue;
    }

    if (result.status === "rejected") {
      netErr++;
      continue;
    }

    // fulfilled이지만 본문이 없거나 최소 길이 미달인 경우
    switch (result.value.reason) {
      case "httpErr":
        httpErr++;
        break;
      case "netErr":
        netErr++;
        break;
      case "tooShort":
      case null:
      default:
        tooShort++;
        break;
    }
  }

  // Y(=candidates.length + skippedDomainCount)는 이번 배치에서 고려된 상위 소스 전체 수.
  console.log(
    `[jina] fetched ${fetched.length}/${candidates.length + skippedDomainCount} ok (skippedDomain=${skippedDomainCount}, tooShort=${tooShort}, httpErr=${httpErr}, netErr=${netErr})`
  );

  recordDiagnostic("fulltext_selection", fetched.length ? "ok" : "empty", {
    inputCount: candidates.length, outputCount: fetched.length, skippedCount: skippedDomainCount,
    droppedCount: tooShort,
  });
  return fetched;
}
