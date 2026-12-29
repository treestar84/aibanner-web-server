interface OfficialCompany {
  /** 키워드에 이 이름이 있을 때만 그 회사의 소식으로 본다. */
  readonly names: readonly string[];
  /** 회사가 직접 쓰는 글만 올라오는 곳. 경로까지 적으면 그 아래만 인정한다. */
  readonly sites: readonly string[];
}

// 사용자가 글을 올릴 수 있는 곳(공유 대화, 모델 저장소, 게시판)은 넣지 않는다.
const OFFICIAL_COMPANIES: readonly OfficialCompany[] = [
  { names: ["openai", "chatgpt", "gpt", "codex", "sora"], sites: ["openai.com"] },
  { names: ["anthropic", "claude"], sites: ["anthropic.com", "claude.com"] },
  {
    names: ["google", "gemini", "gemma", "deepmind", "veo", "notebooklm"],
    sites: ["blog.google", "deepmind.google", "ai.google.dev", "developers.googleblog.com", "cloud.google.com"],
  },
  { names: ["meta", "llama"], sites: ["ai.meta.com", "about.fb.com"] },
  {
    names: ["microsoft", "azure", "copilot"],
    sites: ["blogs.microsoft.com", "devblogs.microsoft.com", "azure.microsoft.com"],
  },
  { names: ["github", "copilot"], sites: ["github.blog", "docs.github.com"] },
  { names: ["moonshot", "kimi"], sites: ["kimi.ai/blog", "kimi.ai/resources", "platform.kimi.ai", "platform.moonshot.ai", "platform.moonshot.cn"] },
  { names: ["deepseek"], sites: ["deepseek.com"] },
  { names: ["qwen", "alibaba"], sites: ["qwen.ai", "qwenlm.github.io", "alibabacloud.com/help", "alibabacloud.com/press-room"] },
  { names: ["tencent", "hunyuan"], sites: ["tencent.com/en-us", "hunyuan.tencent.com"] },
  { names: ["mistral"], sites: ["mistral.ai"] },
  { names: ["xai", "grok"], sites: ["x.ai"] },
  { names: ["nvidia"], sites: ["blogs.nvidia.com", "developer.nvidia.com", "nvidianews.nvidia.com"] },
  { names: ["amazon", "aws", "bedrock"], sites: ["aws.amazon.com", "aboutamazon.com"] },
  { names: ["apple"], sites: ["apple.com/newsroom", "machinelearning.apple.com", "developer.apple.com/news"] },
  { names: ["cursor"], sites: ["cursor.com"] },
  { names: ["cognition", "devin"], sites: ["cognition.ai", "devin.ai"] },
  { names: ["vercel"], sites: ["vercel.com/blog", "vercel.com/changelog", "vercel.com/docs", "ai-sdk.dev"] },
  { names: ["ollama"], sites: ["ollama.com/blog", "docs.ollama.com"] },
  { names: ["langchain", "langgraph"], sites: ["langchain.com/blog", "blog.langchain.com", "docs.langchain.com"] },
  { names: ["ideogram"], sites: ["about.ideogram.ai", "docs.ideogram.ai"] },
  { names: ["elevenlabs"], sites: ["elevenlabs.io/blog", "elevenlabs.io/docs"] },
];

// 공식 사이트 아래에 있어도 사용자가 글을 쓰는 곳.
const USER_CONTENT_HOST = /^(chat|community|forums?|discuss|discussions|answers)\./;

interface OfficialKeyword {
  readonly keyword: string;
  readonly keyword_en?: string | null;
}

/** 대표 기사는 회차에 저장된 주소로만 정한다. 공식 출처와 일치하지 않을 수도 있다. */
export function sourceFlags(url: string, keyword: OfficialKeyword & { top_source_url: string | null }) {
  return {
    isOfficial: isOfficialSource(url, keyword),
    isPrimary: Boolean(url) && url === keyword.top_source_url,
  };
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`(?<![a-z])${name}(?![a-z])`).test(text);
}

/** 이 키워드를 만든 회사가 직접 낸 글인지. 목록에 없으면 늘 아니라고 답한다. */
export function isOfficialSource(url: string, keyword: OfficialKeyword): boolean {
  let host: string;
  let path: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return false;
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    path = `${parsed.pathname.toLowerCase().replace(/\/+$/, "")}/`;
  } catch {
    return false;
  }
  if (USER_CONTENT_HOST.test(host)) return false;

  const text = `${keyword.keyword} ${keyword.keyword_en ?? ""}`.toLowerCase();
  return OFFICIAL_COMPANIES.some(
    ({ names, sites }) =>
      names.some((name) => mentions(text, name)) &&
      sites.some((site) => {
        const slash = site.indexOf("/");
        const siteHost = slash < 0 ? site : site.slice(0, slash);
        const sitePath = slash < 0 ? "/" : `${site.slice(slash)}/`;
        return (host === siteHost || host.endsWith(`.${siteHost}`)) && path.startsWith(sitePath);
      })
  );
}
