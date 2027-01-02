import type { RssItem } from "./rss";
import { collectParts, SourceDisabledError, type SourceReport, type SourceSample } from "./source_report";

// ─── Tracked Repos ───────────────────────────────────────────────────────────

const TRACKED_REPOS: string[] = [
  "ollama/ollama",
  "langchain-ai/langchain",
  "langchain-ai/langgraph", // audit-A#L222 (그래프 기반 에이전트)
  "crewAIInc/crewAI",
  "microsoft/autogen",
  "run-llama/llama_index",
  "vllm-project/vllm",
  "huggingface/transformers",
  "ggml-org/llama.cpp",
  "LadybirdBrowser/ladybird",
  "anthropics/claude-code",
  "vercel/ai",
  "openai/openai-python",
  "google-gemini/deprecated-generative-ai-python", // 보관된 기존 SDK. 새 SDK는 추적하지 않는다.
  "OpenHands/OpenHands",
  "continuedev/continue",
  "Aider-AI/aider", // audit-A#L218 (CLI 기반 페어 코딩)
  "BerriAI/litellm", // audit-A#L219 (LLM 라우터)
  "open-webui/open-webui", // audit-A#L220 (셀프 호스팅 LLM UI)
];

export function isTrackedRelease(url: URL) {
  if (url.origin !== "https://github.com" || url.username || url.password) return false;
  const path = url.pathname.toLowerCase();
  return TRACKED_REPOS.some(repo => {
    const prefix = "/" + repo.toLowerCase() + "/releases/tag/";
    return path.startsWith(prefix) && path.length > prefix.length && path[prefix.length] !== "/";
  });
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface GithubRelease {
  tag_name: string;
  name: string | null;
  html_url: string;
  published_at: string;
  prerelease: boolean;
  body: string | null;
}

/** 제목에 붙이는 시험판 표시. 순위 정책이 이 표시로 시험판을 알아본다. */
export const PRERELEASE_MARK = "(pre-release)";

// ─── Fetch ───────────────────────────────────────────────────────────────────

async function fetchReleases(
  repo: string,
  token: string,
  cutoff: Date,
  sample: SourceSample
): Promise<RssItem[]> {
  const pageSize = 5;
  sample.attempts = 1;
  const res = await fetch(
    `https://api.github.com/repos/${repo}/releases?per_page=${pageSize}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(6000),
    }
  );

  sample.http = sample.firstHttp = res.status;
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${res.status}`);
  }

  const releases: GithubRelease[] = await res.json();

  sample.raw = releases.length;
  // 필터 전의 첫 페이지만 관찰한다. 다음 페이지를 요청하거나 누락을 단정하지 않는다.
  const now = Date.now();
  sample.dated = releases.filter(r => {
    const published = Date.parse(r.published_at);
    return published > cutoff.getTime() && published <= now;
  }).length;
  sample.releasePage = releases.length < pageSize ? "short"
    : sample.dated === releases.length ? "possibly_truncated" : "full";
  return releases
    .filter((r) => {
      const pubDate = new Date(r.published_at);
      return pubDate > cutoff;
    })
    .map((r) => ({
      title: `${repo} ${r.tag_name}${r.prerelease ? ` ${PRERELEASE_MARK}` : ""}: ${r.name ?? r.tag_name}`,
      link: r.html_url,
      publishedAt: new Date(r.published_at),
      summary: (r.body ?? "").slice(0, 500),
      sourceDomain: "github.com",
      feedTitle: `GitHub Release: ${repo}`,
      tier: "P1_CONTEXT" as const,
      lang: "en",
    }));
}

// ─── Public API ──────────────────────────────────────────────────────────────

export async function collectGithubReleaseItems(windowHours = 72): Promise<SourceReport> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new SourceDisabledError("GITHUB_TOKEN not set");
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  return collectParts(
    TRACKED_REPOS.map((repo) => ({ name: repo, collect: sample => fetchReleases(repo, token, cutoff, sample) })),
    { measure: true }
  );
}
