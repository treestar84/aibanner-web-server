/**
 * 두 이름이 같은 소식을 가리키는지 판단하는 단 하나의 기준.
 *
 * - same: 표기만 다르다(띄어쓰기, 대소문자, 하이픈, 한글/영문, 회사 이름 앞붙임, "출시" 같은 꼬리말).
 * - different: 서로 다른 것이 분명하다(버전, 등급, 제품 단어, 회사가 어긋남).
 * - related: 한쪽이 더 자세하다("Gemini 3.8" ↔ "Gemini 3.8 Flash"). 같다고 단정하지 않는다.
 * - unknown: 이름만으로는 알 수 없다(옛 이름과 새 이름 등).
 *
 * 이름표(keyword_id) 연결과 요약 재사용은 same일 때만 한다. 틀렸을 때의 손해가
 * "요약 하나를 새로 쓴다"와 "다른 소식의 설명이 붙는다"로 크게 다르기 때문이다.
 */
export type TopicRelation = "same" | "related" | "different" | "unknown";

export interface TopicIdentity {
  /** 표기 차이를 없앤 비교용 이름. 같은 소식이면 같은 값이 나온다. */
  readonly key: string;
  /**
   * 제품 계열. 패치·시험판·날짜 번호는 빼고 "Claude Opus 5.6" 같은 정식 버전은 남긴다.
   * 버전 번호만 계속 바뀌는 도구가 매번 새 소식으로 세어지지 않게 할 때 쓴다.
   */
  readonly seriesKey: string;
  readonly words: readonly string[];
  /** "5.6", "0.163.0-alpha.11", "1017"처럼 숫자로 구분되는 부분. 나온 순서를 지킨다. */
  readonly versions: readonly string[];
  readonly vendor: string | null;
  /** 이름이 여러 회사 제품을 뜻할 수 있어 회사가 있어야 구분된다. */
  readonly needsVendor: boolean;
}

// 한글 표기와 줄임말을 영문 표준 표기로 맞춘다. 긴 표현이 먼저 와야 한다.
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/model context protocol/g, "mcp"],
  [/retrieval[\s-]augmented generation/g, "rag"],
  [/large language models?/g, "llm"],
  [/text[\s-]to[\s-]speech/g, "tts"],
  [/speech[\s-]to[\s-]text/g, "stt"],
  [/command[\s-]line(?: interface)?/g, "cli"],
  [/open[\s-]source/g, "opensource"],
  [/release notes?/g, "release"],
  [/오픈\s*소스/g, " opensource "],
  [/바이브\s*코딩/g, " vibe coding "],
  [/클로드\s*코드/g, " claude code "],
  [/깃\s*허브/g, " github "],
  [/챗\s*(?:gpt|지피티)/g, " chatgpt "],
  [/오픈\s*(?:ai|에이아이)/g, " openai "],
  [/딥\s*시크/g, " deepseek "],
  [/딥\s*마인드/g, " deepmind "],
  [/노트북\s*(?:lm|엘엠)/g, " notebooklm "],
  [/나노\s*바나나/g, " nano banana "],
  [/허깅\s*페이스/g, " huggingface "],
  [/hugging face/g, "huggingface"],
  [/마이크로\s*소프트/g, " microsoft "],
  [/open ai(?![a-z])/g, "openai"],
  [/deep seek/g, "deepseek"],
  [/deep mind/g, "deepmind"],
  [/git hub/g, "github"],
  [/chat gpt/g, "chatgpt"],
  [/chat\s*gpt/g, "chatgpt"],
  [/\bkimi k(?=\d)/g, "kimi "],
  [/x\.ai/g, "xai"],
  [/z\.ai/g, "zai"],
];

const KOREAN_WORDS: ReadonlyMap<string, string> = new Map([
  ["클로드", "claude"], ["앤트로픽", "anthropic"], ["앤스로픽", "anthropic"],
  ["오퍼스", "opus"], ["오푸스", "opus"], ["소네트", "sonnet"], ["소넷", "sonnet"],
  ["하이쿠", "haiku"], ["페이블", "fable"], ["아스트라", "astra"], ["루나", "luna"], ["테라", "terra"],
  ["헬륨", "helium"], ["뮤즈", "muse"], ["스파크", "spark"], ["리리아", "lyria"],
  ["안티그래비티", "antigravity"], ["훈위안", "hunyuan"], ["데빈", "devin"], ["올라마", "ollama"],
  ["랭체인", "langchain"], ["윈드서프", "windsurf"], ["오픈라우터", "openrouter"],
  ["문샷", "moonshot"], ["텐센트", "tencent"], ["바이두", "baidu"], ["알리바바", "alibaba"],
  ["바이트댄스", "bytedance"], ["화웨이", "huawei"], ["삼성", "samsung"], ["네이버", "naver"],
  ["카카오", "kakao"],
  ["제미나이", "gemini"], ["제미니", "gemini"], ["젬마", "gemma"], ["구글", "google"],
  ["코덱스", "codex"], ["소라", "sora"], ["커서", "cursor"], ["코파일럿", "copilot"],
  ["메타", "meta"], ["라마", "llama"], ["엔비디아", "nvidia"], ["네모트론", "nemotron"],
  ["미스트랄", "mistral"], ["큐원", "qwen"], ["그록", "grok"], ["키미", "kimi"],
  ["퍼플렉시티", "perplexity"], ["미드저니", "midjourney"], ["아마존", "amazon"], ["애플", "apple"],
  ["플래시", "flash"], ["프로", "pro"], ["미니", "mini"], ["나노", "nano"], ["라이트", "lite"],
  ["맥스", "max"], ["플러스", "plus"], ["터보", "turbo"], ["울트라", "ultra"], ["프리뷰", "preview"],
  ["스몰", "small"], ["라지", "large"], ["베이스", "base"],
  ["에이전트", "agent"], ["스킬", "skill"], ["플러그인", "plugin"], ["서버", "server"],
  ["코딩", "coding"], ["마켓플레이스", "marketplace"], ["벤치마크", "benchmark"],
  ["하네스", "harness"], ["메모리", "memory"], ["게이트웨이", "gateway"], ["앱", "app"],
  ["모델", "model"], ["버전", "version"], ["이미지", "image"], ["음성", "voice"],
  ["라이브", "live"], ["로보틱스", "robotics"], ["데스크톱", "desktop"], ["데스크탑", "desktop"], ["클라우드", "cloud"],
  ["스튜디오", "studio"], ["브라우저", "browser"], ["워크플로", "workflow"], ["워크플로우", "workflow"],
  ["프롬프트", "prompt"], ["프레임워크", "framework"], ["오케스트레이션", "orchestration"],
]);
// 기사 제목에서는 "하네스를", "코덱스가"처럼 조사가 붙는다.
const KOREAN_PARTICLE_RE = /(?:에서|으로|에는|부터|까지|처럼|보다|이|가|을|를|은|는|의|에|와|과|도|로)$/;

function toEnglish(token: string): string {
  return KOREAN_WORDS.get(token) ?? KOREAN_WORDS.get(token.replace(KOREAN_PARTICLE_RE, "")) ?? token;
}

// 뜻은 같고 표기만 다른 영어 낱말. 제품 이름(Canvas 등)을 건드리지 않도록 목록으로만 다룬다.
const SINGULAR: ReadonlyMap<string, string> = new Map(
  [
    "agent", "skill", "plugin", "model", "api", "tool", "server", "extension", "connector", "app",
    "image", "query", "profile", "workflow", "benchmark", "hook", "subagent", "prompt", "mod",
    "framework", "sdk", "cli", "integration", "feature", "template", "recipe", "file", "pack",
    "conversation", "subscription", "assistant", "dataset", "embedding", "library", "project",
  ].flatMap((word) => [
    [word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`, word] as const,
  ])
);

// 소식의 "대상"이 아니라 "나왔다"는 사실만 말하는 낱말. 가격·장애·인수처럼
// 다른 사건을 뜻하는 낱말은 넣지 않는다. 넣으면 서로 다른 소식이 합쳐진다.
const RELEASE_WORDS = new Set([
  "release", "released", "releases", "releasing", "launch", "launched", "launches", "launching",
  "announce", "announced", "announces", "announcement", "introduce", "introduced", "introduces",
  "introducing", "unveil", "unveiled", "unveils", "debut", "debuts", "available", "availability",
  "update", "updated", "updates", "new", "official", "officially", "version", "ver",
  "출시", "공개", "발표", "업데이트", "신규", "새로운", "정식", "공식", "선보여", "등장", "소식",
]);
const FILLER_WORDS = new Set([
  "the", "a", "an", "of", "for", "to", "in", "on", "with", "and", "at", "from", "by", "as", "is", "its", "it",
  "의", "용", "및", "와", "과", "를", "을", "위한",
]);
// 다른 특징적인 낱말이 남아 있을 때만 버린다. "OpenAI models"의 models는 남겨야 한다.
const SOFT_WORDS = new Set(["ai", "model"]);
// 회사 이름만 남으면 "Vercel AI"(개발 도구)와 "Vercel"(회사)이 같아지므로 버리지 않는다.
const COMPANY_ONLY_NAMES = new Set([
  "vercel", "cloudflare", "stripe", "shopify", "databricks", "snowflake", "salesforce", "adobe",
  "oracle", "intel", "amd", "qualcomm", "docker", "gitlab", "atlassian", "notion", "slack", "zoom",
]);

const VENDORS: ReadonlyMap<string, string> = new Map([
  ["openai", "openai"], ["anthropic", "anthropic"], ["anthropics", "anthropic"],
  ["google", "google"], ["deepmind", "google"], ["alphabet", "google"],
  ["microsoft", "microsoft"], ["azure", "microsoft"], ["github", "github"], ["meta", "meta"],
  ["nvidia", "nvidia"], ["amazon", "amazon"], ["aws", "amazon"], ["apple", "apple"],
  ["alibaba", "alibaba"], ["qwenlm", "alibaba"], ["xai", "xai"], ["moonshot", "moonshot"], ["moonshotai", "moonshot"],
  ["zai", "zhipu"], ["zhipu", "zhipu"], ["zhipuai", "zhipu"], ["tencent", "tencent"],
  ["baidu", "baidu"], ["bytedance", "bytedance"], ["mistralai", "mistral"], ["berriai", "berriai"],
  ["inclusionai", "inclusionai"], ["huggingface", "huggingface"], ["ibm", "ibm"], ["samsung", "samsung"],
  ["naver", "naver"], ["kakao", "kakao"], ["liquidai", "liquidai"], ["sakana", "sakana"],
]);

// 회사 이름이 빠져도 어느 회사 것인지 정해지는 제품. 앞의 회사 이름은 있으나 없으나 같다.
const PRODUCT_VENDOR: ReadonlyMap<string, string> = new Map([
  ["claude", "anthropic"], ["gpt", "openai"], ["chatgpt", "openai"], ["codex", "openai"],
  ["sora", "openai"], ["gemini", "google"], ["gemma", "google"], ["antigravity", "google"],
  ["notebooklm", "google"], ["llama", "meta"], ["qwen", "alibaba"], ["grok", "xai"],
  ["kimi", "moonshot"], ["glm", "zhipu"], ["hunyuan", "tencent"], ["ernie", "baidu"],
  ["nemotron", "nvidia"], ["cuda", "nvidia"], ["mistral", "mistral"], ["litellm", "berriai"],
  ["ling", "inclusionai"],
]);

// 여러 회사가 같은 이름을 쓴다. 회사가 적히지 않으면 어느 쪽인지 정하지 않는다.
const SHARED_PRODUCT_NAMES = new Set(["copilot"]);
const SHARED_PRODUCT_COMPANIONS = new Set(["copilot", "app", "chat", "agent", "api", "desktop", "pro"]);

// 회사 이름을 떼면 무엇인지 알 수 없는 낱말. 이런 말만 남으면 회사 이름을 도로 붙인다.
const GENERIC_WORDS = new Set([
  "ai", "api", "app", "cli", "sdk", "agent", "model", "tool", "skill", "plugin", "server", "platform",
  "memory", "gateway", "assistant", "coding", "code", "voice", "image", "video", "search", "chat",
  "benchmark", "framework", "library", "project", "extension", "marketplace", "harness", "service",
  "cloud", "studio", "desktop", "web", "mobile", "enterprise", "team", "business", "profile",
  "frontier", "opensource", "python", "javascript", "typescript", "security", "data", "research",
  "toolkit", "tracker", "scanner", "router", "runtime", "builder", "kit", "engine", "orchestrator",
  "monitor", "dashboard", "editor", "terminal", "browser", "bot", "layer", "proxy", "registry",
  "llm", "mcp", "rag", "prompt", "workflow", "integration", "feature", "policy", "pricing", "price",
  "subscription", "plan", "partnership", "event", "conference", "decision", "tts", "stt", "pro", "mini",
  "plus", "max", "lite", "flash", "ultra", "turbo", "preview", "beta", "live",
]);

const CLAUDE_LINES = new Set(["opus", "sonnet", "haiku", "fable"]);
const CHANNEL = "(?:alpha|beta|rc|nightly|dev|canary|preview|pre|insiders)";
const VERSION_RE = new RegExp(
  // 1) 날짜형 2026-10-10  2) 점이 있는 버전  3) 정수. 뒤에 붙은 배포 단계도 함께 읽는다.
  `(?<![\\p{L}\\p{N}.])v?(\\d{4}-\\d{2}-\\d{2}|\\d+(?:\\.\\d+)*)` +
    // 숫자 묶음 사이에는 구분 기호가 꼭 있어야 한다. 없어도 되게 하면 긴 숫자에서 처리 시간이 폭증한다.
    `((?:[-.]?${CHANNEL}(?:[-.]?\\d+(?:[-.]\\d+)*)?|-\\d+)?)(?![\\p{L}\\p{N}])`,
  "gu"
);

export function unifySpelling(raw: string): string {
  let text = raw
    .normalize("NFKC")
    // "LiquidAI"와 "Liquid AI"를 같은 두 낱말로 읽는다. 회사 이름 하나로 굳은 표기는 아래에서 되돌린다.
    .replace(/([a-z])AI(?![a-z])/g, "$1 AI")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/'s(?![a-z])/g, "")
    // 배포 태그 앞머리: rust-v0.153.4 → v0.153.4
    .replace(/\brust-v(?=\d)/g, "v");
  text = text
    .replace(/\b(open|x|berri|inclusion|zhipu|moonshot|mistral) ai\b/g, "$1ai")
    .replace(/\bliquid ai\b(?=\s*:?\s*\S)/g, "liquidai");
  for (const [pattern, replacement] of PHRASES) text = text.replace(pattern, replacement);
  return text;
}

/** 저장소 소유자 표기(ggml-org, vllm-project)는 제품 이름이 아니라 만든 곳이다. */
function splitOwner(text: string): { owner: string | null; rest: string } {
  const prefix = text.match(/^\s*([a-z0-9][a-z0-9-]*-(?:org|project|labs|ai|inc|team|hq))[\s:/]+(?=\S)/);
  if (prefix) return { owner: prefix[1].replace(/-/g, ""), rest: text.slice(prefix[0].length) };
  const suffix = text.match(/^(.*\S)\s+by\s+(\S.*)$/);
  if (suffix) return { owner: suffix[2].replace(/[^\p{L}\p{N}]+/gu, ""), rest: suffix[1] };
  return { owner: null, rest: text };
}

/** 0.163.2, 2026.10.5, 5.0-beta.1, 1017처럼 자주 바뀌는 번호. */
function isMinorNumber(number: string, channel: string): boolean {
  return channel !== "" || number.split(/[.-]/).length >= 3 || Number(number) >= 1000;
}

function normalizeVersion(number: string, channel: string): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(number)
    ? number.replace(/-/g, "")
    // 5 = 5.0, 0.163 = 0.163.0. 뒤에 붙은 0만 지운다.
    : number.split(".").map((part) => String(Number(part))).join(".").replace(/(?:\.0)+$/, "");
  const suffix = channel.replace(/^[-.]/, "").replace(/[-.]/g, ".").replace(/([a-z])(\d)/g, "$1.$2");
  return suffix ? `${base}-${suffix}` : base;
}

export interface NameToken {
  readonly kind: "word" | "version";
  readonly value: string;
  /** 자주 바뀌는 번호(패치, 시험판, 날짜). word에서는 항상 false. */
  readonly minor: boolean;
}

/** 이름과 기사 제목을 같은 규칙으로 낱말과 버전으로 나눈다. 순서를 지킨다. */
export function tokenizeName(unified: string): NameToken[] {
  const found: NameToken[] = [];
  const marked = unified
    // 버전 표기로 쓴 하이픈: v4-1 → v4.1, opus-4-6 → opus 4.6
    .replace(/(?<![\d.])(v?\d{1,2})-(\d{1,2})(?![\d.-]|[a-z])/g, "$1.$2")
    // llama.cpp b13683처럼 b로 시작하는 빌드 번호
    .replace(/\bb(?=\d{3,}\b)/g, " ")
    // 이름에 붙은 숫자를 뗀다: gpt4 → gpt 4, qwen3.8 → qwen 3.8
    .replace(/([\p{Script=Hangul}a-z])-?(?=v?\d)/gu, (match, letter: string, offset: number, all: string) => {
      const before = all.slice(Math.max(0, offset - 1), offset);
      return letter === "v" && !/[\p{L}\p{N}]/u.test(before) ? match : `${letter} `;
    })
    .replace(VERSION_RE, (_match, number: string, channel: string) => {
      found.push({
        kind: "version",
        value: normalizeVersion(number, channel),
        minor: isMinorNumber(number, channel),
      });
      return ` \u0001${found.length - 1}\u0001 `;
    })
    // 한글과 영문이 붙은 "MCP서버"를 나눈다.
    .replace(/([a-z0-9])(?=\p{Script=Hangul})/gu, "$1 ")
    .replace(/(\p{Script=Hangul})(?=[a-z0-9])/gu, "$1 ");

  return marked
    .split(/[^\p{L}\p{N}\u0001]+/u)
    .filter((token) => token !== "" && token !== "v")
    .map((token) => {
      const version = token.match(/^\u0001(\d+)\u0001$/);
      if (version) return found[Number(version[1])];
      const word = toEnglish(token);
      return { kind: "word", value: SINGULAR.get(word) ?? word, minor: false };
    });
}

export function parseTopicIdentity(raw: string): TopicIdentity {
  const { owner, rest } = splitOwner(unifySpelling(raw));
  const nameTokens = tokenizeName(rest);
  const versionTokens = nameTokens.filter((token) => token.kind === "version");
  const versions = versionTokens.map((token) => token.value);
  const seriesVersions = versionTokens.filter((token) => !token.minor).map((token) => token.value);
  const tokens = nameTokens.filter((token) => token.kind === "word").map((token) => token.value);

  let vendor: string | null = owner ? VENDORS.get(owner) ?? owner : null;
  const withoutVendor: string[] = [];
  const vendorWords: string[] = [];
  for (const token of tokens) {
    const found = VENDORS.get(token);
    if (found) {
      vendor ??= found;
      vendorWords.push(token);
    } else {
      withoutVendor.push(token);
    }
  }

  let words = withoutVendor.filter((token) => !FILLER_WORDS.has(token) && !RELEASE_WORDS.has(token));
  if (words.some((word) => !SOFT_WORDS.has(word) && (!GENERIC_WORDS.has(word) || versions.length > 0))) {
    const core = words.filter((word) => !SOFT_WORDS.has(word));
    if (!core.every((word) => COMPANY_ONLY_NAMES.has(word))) words = core;
  } else if (words.length >= 3 && words[0] === "ai") {
    // "AI Agent Skills" = "Agent Skills". 두 낱말짜리("AI Gateway")는 AI를 떼면 뜻이 흐려져 남긴다.
    words = words.slice(1);
  }
  if (words.some((word) => CLAUDE_LINES.has(word)) && !words.includes("claude")) words.unshift("claude");
  // Claude Code 안에서 쓰는 모델 이름("Claude Code Opus 5.5")은 그 모델을 말한다.
  if (words.some((word) => CLAUDE_LINES.has(word)) && words.includes("code")) {
    words = words.filter((word) => word !== "code");
  }

  // 남은 말이 전부 흔한 말이면 회사 이름이 곧 제품을 가르는 이름이다.
  if (words.every((word) => GENERIC_WORDS.has(word))) {
    if (vendorWords.length > 0) {
      const kept = new Set([...vendorWords, ...words]);
      words = tokens.filter((token) => kept.has(token));
    } else if (owner) {
      words = [owner, ...words];
    }
  }
  if (words.length === 0) words = tokens.length > 0 ? [...tokens] : [raw.normalize("NFKC").trim().toLowerCase()];

  for (const word of words) {
    const implied = PRODUCT_VENDOR.get(word);
    if (implied) {
      vendor ??= implied;
      break;
    }
  }

  const needsVendor =
    words.some((word) => SHARED_PRODUCT_NAMES.has(word)) &&
    words.every((word) => SHARED_PRODUCT_COMPANIONS.has(word));

  const name = `${words.join("")}${needsVendor ? `[${vendor ?? "?"}]` : ""}`;
  return {
    key: `${name}@${versions.join("+")}`,
    seriesKey: `${name}@${seriesVersions.join("+")}`,
    words,
    versions,
    vendor,
    needsVendor,
  };
}

/** 소식의 대상이 아닌 말(조사, 출시·공개, AI·모델). 기사에서 이름 사이에 끼어도 된다. */
export function isFillerWord(word: string): boolean {
  return FILLER_WORDS.has(word) || RELEASE_WORDS.has(word) || SOFT_WORDS.has(word);
}

export function isVendorWord(word: string): boolean {
  return VENDORS.has(word);
}

export function vendorOf(word: string): string | null {
  return VENDORS.get(word) ?? PRODUCT_VENDOR.get(word) ?? null;
}

export function isGenericWord(word: string): boolean {
  return GENERIC_WORDS.has(word);
}

function vendorsConflict(a: TopicIdentity, b: TopicIdentity): boolean {
  return a.vendor !== null && b.vendor !== null && a.vendor !== b.vendor;
}

/** 대표 버전이 어긋나거나, 둘 다 적은 하위 번호가 다르면 다른 소식이다. */
function versionsConflict(a: readonly string[], b: readonly string[]): boolean {
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index++) {
    if (a[index] !== b[index]) return true;
  }
  return false;
}

function sameWords(a: TopicIdentity, b: TopicIdentity): boolean {
  if (a.words.join("") === b.words.join("")) return true;
  return [...a.words].sort().join(" ") === [...b.words].sort().join(" ");
}

const HANGUL_RE = /\p{Script=Hangul}/u;

/** 낱말표에 없는 한글과 영문을 견주는 경우. 같은 말의 다른 표기일 수 있어 어긋났다고 할 수 없다. */
function mayBeSameWordInOtherScript(left: readonly string[], right: readonly string[]): boolean {
  const hasHangul = (words: readonly string[]) => words.some((word) => HANGUL_RE.test(word));
  return hasHangul(left) !== hasHangul(right);
}

function isInitialism(short: TopicIdentity, long: TopicIdentity): boolean {
  if (short.words.length !== 1 || long.words.length < 3) return false;
  return short.words[0] === long.words.map((word) => word[0]).join("");
}

export function compareTopicNames(left: string, right: string): TopicRelation {
  return compareTopicIdentities(parseTopicIdentity(left), parseTopicIdentity(right));
}

export function compareTopicIdentities(a: TopicIdentity, b: TopicIdentity): TopicRelation {
  if (vendorsConflict(a, b)) return "different";
  if (versionsConflict(a.versions, b.versions)) return "different";

  const wordsMatch = sameWords(a, b) || isInitialism(a, b) || isInitialism(b, a);
  if (wordsMatch) {
    if (a.versions.length !== b.versions.length) return "related";
    if ((a.needsVendor || b.needsVendor) && a.vendor !== b.vendor) return "related";
    return "same";
  }

  const left = new Set(a.words);
  const right = new Set(b.words);
  const shared = [...left].filter((word) => right.has(word));
  const onlyLeft = [...left].filter((word) => !right.has(word));
  const onlyRight = [...right].filter((word) => !left.has(word));
  if (onlyLeft.length === 0 || onlyRight.length === 0) return "related";

  // 공통점이 "agent", "memory" 같은 흔한 말뿐이면 이름으로는 판단할 수 없다.
  if (shared.every((word) => GENERIC_WORDS.has(word))) return "unknown";
  if (mayBeSameWordInOtherScript(onlyLeft, onlyRight)) return "unknown";
  // 같은 제품군인데 서로 다른 낱말을 하나씩 더 가지면 다른 제품이다(Gemini Live ↔ Gemini Robotics).
  return "different";
}

export function isSameTopicName(left: string, right: string): boolean {
  return compareTopicNames(left, right) === "same";
}
