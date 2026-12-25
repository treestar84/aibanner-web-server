// Exa Search API 연동 — Tavily 호출이 실패했거나 이번 달 한도를 다 썼을 때만 쓴다.
import { recordDiagnostic, diagnosticFailure } from "./diagnostics";

export interface ExaResult {
  title: string;
  url: string;
  content: string;
  publishedDate?: string | null;
}

interface ExaApiResultItem {
  title?: string;
  url?: string;
  text?: string;
  publishedDate?: string;
}

interface ExaApiResponse {
  results?: ExaApiResultItem[];
}

// 결과 10건까지가 기본 요금이다. 그 위로는 한 건마다 요금이 붙는다.
const EXA_MAX_RESULTS = 10;

/**
 * EXA_API_KEY가 설정되어 있을 때만 Exa 폴백을 활성화한다.
 */
export function isExaEnabled(): boolean {
  return Boolean(process.env.EXA_API_KEY && process.env.EXA_API_KEY.trim() !== "");
}

function resolveStartPublishedDate(timeRange: "day" | "week" | "month"): string {
  const daysAgo = timeRange === "day" ? 1 : timeRange === "week" ? 7 : 30;
  const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return date.toISOString();
}

/**
 * Exa Search API로 검색한다. 실패(비-2xx, 예외) 시 항상 빈 배열을 반환하며 절대 throw하지 않는다.
 */
export async function exaSearch(
  query: string,
  options: {
    maxResults: number;
    timeRange: "day" | "week" | "month";
    includeDomains?: readonly string[];
  }
): Promise<ExaResult[]> {
  const apiKey = process.env.EXA_API_KEY;
  if (!apiKey) {
    recordDiagnostic("search_exa", "disabled");
    return [];
  }

  const diagnosticStarted = Date.now();
  try {
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query,
        numResults: Math.min(options.maxResults, EXA_MAX_RESULTS),
        ...(options.includeDomains ? { includeDomains: options.includeDomains } : {}),
        type: "auto",
        contents: {
          text: { maxCharacters: 1500 },
        },
        startPublishedDate: resolveStartPublishedDate(options.timeRange),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      recordDiagnostic("search_exa", "http_error", { requestCount: 1, maxHttpStatus: res.status, durationMs: Date.now() - diagnosticStarted });
      console.warn(`[exa] search failed: HTTP ${res.status}`);
      return [];
    }

    const data = (await res.json()) as ExaApiResponse;
    const results = data.results ?? [];

    const selected = results
      .filter((r) => Boolean(r.url))
      .map((r) => ({
        title: r.title ?? "",
        url: r.url as string,
        content: r.text ?? "",
        publishedDate: r.publishedDate ?? null,
      }));
    recordDiagnostic("search_exa", selected.length ? "ok" : "empty", { requestCount: 1, outputCount: selected.length, durationMs: Date.now() - diagnosticStarted });
    return selected;
  } catch (error) {
    recordDiagnostic("search_exa", diagnosticFailure(error), { requestCount: 1, durationMs: Date.now() - diagnosticStarted });
    console.warn(`[exa] search failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
