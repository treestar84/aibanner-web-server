import type { RssItem } from "./rss";
import { collectParts, SourceDisabledError, type SourceReport } from "./source_report";

const SUBREDDITS = [
  "MachineLearning",
  "artificial",
  "LocalLLaMA",
  "vibecoding",
  "PromptEngineering",
  "cursor",
  "ClaudeAI",
  "ChatGPTCoding",
  "ollama",
  // audit-A#L239-240, #L344: 인디 빌더 / 신규 도구 발굴 채널
  "SideProject",
  "OpenAI",
  "aipromptprogramming",
  "IndieHacking",
  // 2026-07 소스 확장: 이 실행 환경의 egress IP가 reddit.com/api.reddit.com에
  // 전면 403을 반환해 후보 서브레딧 존재/활성 여부를 직접 검증하지 못함(기존
  // 서브레딧 재요청도 동일하게 403). 검증이 차단된 상태이므로 잘 알려진
  // 대형/활성 서브레딧만 보수적으로 추가.
  "singularity",
  "StableDiffusion",
  "ChatGPT",
];

interface RedditPost {
  data: {
    title: string;
    permalink: string;
    url: string;
    created_utc: number;
    score: number;
    num_comments: number;
    selftext?: string;
    link_flair_text?: string;
  };
}

interface RedditListing {
  data: {
    children: RedditPost[];
  };
}

type RedditEndpoint = "hot" | "rising";

// Reddit blocks generic / cloud-egress User-Agents with 403/429.
// Use the Reddit-recommended UA format: "platform:appId:version (by /u/owner)".
// Override via env REDDIT_USER_AGENT for production accounts.
const REDDIT_USER_AGENT =
  process.env.REDDIT_USER_AGENT ??
  "web:com.aitrendnews.widget:v1.0 (by /u/aitrendnews)";

// Reddit은 2025년 11월부터 새 API 키를 승인제로만 내주고, 2026년 5월부터 로그인 없는
// 요청을 막았다. 승인받은 키가 없으면 요청을 보내지 않는다(항상 403).
let cachedToken: { token: string; expiresAt: number } | null = null;

async function getRedditAccessToken(): Promise<string> {
  const clientId = process.env.REDDIT_CLIENT_ID;
  const clientSecret = process.env.REDDIT_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new SourceDisabledError("no approved Reddit API credentials");
  }
  if (cachedToken && cachedToken.expiresAt > Date.now() + 30_000) return cachedToken.token;

  const res = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "User-Agent": REDDIT_USER_AGENT,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`OAuth token HTTP ${res.status}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return cachedToken.token;
}

async function fetchSubreddit(
  subreddit: string,
  cutoff: Date,
  endpoint: RedditEndpoint,
  accessToken: string
): Promise<RssItem[]> {
  const limit = endpoint === "rising" ? 15 : 30;
  const res = await fetch(
    `https://oauth.reddit.com/r/${subreddit}/${endpoint}?limit=${limit}&raw_json=1`,
    {
      headers: { "User-Agent": REDDIT_USER_AGENT, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: RedditListing = await res.json();

  return data.data.children
    .filter((post) => {
      const created = new Date(post.data.created_utc * 1000);
      return created > cutoff && post.data.title;
    })
    .map((post) => ({
      title: post.data.title,
      link: `https://www.reddit.com${post.data.permalink}`,
      publishedAt: new Date(post.data.created_utc * 1000),
      summary: (post.data.selftext ?? "").slice(0, 500),
      // 서브레딧별 가상 서브도메인: 여러 서브레딧에서 동시에 화제인 토픽이
      // domains=1로 뭉개지지 않도록 분리 집계한다.
      // `.reddit.com` suffix를 유지해 source_category 등의 suffix 매칭과 호환.
      sourceDomain: `${subreddit.toLowerCase()}.reddit.com`,
      feedTitle: `r/${subreddit}`,
      tier: "COMMUNITY" as const,
      lang: "en",
      engagement: {
        score: post.data.score,
        comments: post.data.num_comments,
      },
    }));
}

export async function collectRedditItems(windowHours = 72): Promise<SourceReport> {
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const accessToken = await getRedditAccessToken();
  return collectParts(
    SUBREDDITS.map((subreddit) => ({
      name: `r/${subreddit}`,
      collect: async () =>
        (await Promise.all([
          fetchSubreddit(subreddit, cutoff, "hot", accessToken),
          fetchSubreddit(subreddit, cutoff, "rising", accessToken),
        ])).flat(),
    })),
    { gapMs: 1000 } // Reddit 요청 한도
  );
}
