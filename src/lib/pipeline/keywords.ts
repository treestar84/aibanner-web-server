import { measureCompletion, modelFetch, safeModelError } from "./model_usage";
import type { RssItem } from "./rss";
import OpenAI from "openai";
import { isExcludedKeyword } from "./keyword_exclusions";
import type { PipelineMode } from "./mode";
import { filterByAudienceRelevance } from "./audience_relevance";
import { isKeywordBoostOnly } from "./keyword_boost_policy";
import {
  buildEvidenceNames,
  classifyEvidence,
  prepareArticle,
  sharesSpecificWord,
} from "./evidence_match";
import { buildKeywordId, normalizeKeywordSurface } from "./keyword_slug";
import { compareTopicNames, isSameTopicName, parseTopicIdentity } from "./topic_identity";

// ─── Generic term filter (hard filter — safety net after LLM extraction) ─────

const GENERIC_TERMS = new Set([
  // English standalone common nouns
  "ai", "ml", "dl", "rl", "nlp",
  "agent", "agents", "model", "models", "llm", "openai", "google",
  "anthropic", "meta", "inference", "reasoning", "benchmark", "dataset",
  "machine learning", "deep learning", "neural network", "language model",
  "large language model", "transformer", "fine-tuning", "prompt", "chatbot",
  "multimodal", "open source", "open-source",
  // Generic AI compound phrases
  "ai agents", "ai tools", "ai apps", "llm agents", "ml models", "ai models",
  // Korean
  "에이전트", "추론", "추론속도", "모델", "인공지능", "딥러닝", "머신러닝",
  "언어모델", "파인튜닝", "프롬프트", "챗봇", "오픈소스",
]);

// 복합 구 전체가 이 단어들로만 구성되면 generic phrase로 간주
const GENERIC_WORDS = new Set([
  // 2-char tech acronyms (short but generic alone)
  "ai", "ml", "dl", "rl", "cv",
  // Common tech nouns
  "agent", "agents", "model", "models", "llm", "llms", "tool", "tools",
  "development", "application", "applications", "system", "systems",
  "powered", "enhanced", "based", "driven", "enabled", "focused",
  "platform", "service", "pipeline", "discussion", "use", "usage",
  "military", "industrial", "enterprise", "commercial", "startup", "startups",
  "new", "latest", "next", "generation", "gen", "advanced",
  "open", "source", "scale", "large", "small",
  "playlist", "playlists", "animation", "video", "audio",
  // language / vision / reasoning stack terms
  "language", "vision", "reasoning", "multimodal", "inference",
  "safety", "security", "privacy", "alignment", "interpretable",
  // research/market terms
  "market", "insights", "research", "analysis", "report", "trends", "trend",
  "industry", "business", "adoption", "deployment", "integration", "dynamics",
  // business/event terms
  "acquisition", "funding", "investment", "startup", "startups",
  "release", "launch", "update", "announcement",
  // descriptive adjectives
  "open", "source", "free", "fast", "efficient", "scalable", "capable",
  "capable", "reliable", "robust", "automated", "intelligent",
  // media/content terms
  "animation", "video", "audio", "playlist", "playlists", "content", "media",
  // extension/plugin/feature
  "plugin", "plugins", "extension", "extensions", "feature", "features",
  "capability", "capabilities", "functionality",
  // misc common nouns that don't anchor a specific entity
  "issues", "problems", "challenges", "concerns", "implications",
  "overview", "summary", "guide", "tutorial", "introduction",
  // web/data/realtime generic terms
  "real", "time", "realtime", "web", "data", "search", "query", "access",
  "retrieval", "online", "live", "stream", "streaming",
  // major company names (too generic alone without specific product)
  "google", "microsoft", "apple", "amazon", "nvidia", "intel", "samsung",
  // Korean generic single words (company names are handled via GENERIC_TERMS, but compound phrases need these)
  "에이전트", "모델", "플랫폼", "협업", "솔루션", "시스템", "서비스",
  "향상", "개선", "분석", "연구", "활용", "추진", "확대", "도입",
  "정확도", "성능", "속도", "효율", "비용", "비서", "자동화",
  "시장", "산업", "기업", "스타트업", "파트너십", "계약",
  // Step 3 추가: 한국어 generic 확장
  "확대", "인수", "기여", "공개", "탐지", "구축",
  "데이터", "엔지니어링", "프로젝트", "설계",
  "이후", "동시", "기반", "학습", "학습용",
  "음악", "마케팅", "애니메이션",
  "투자", "경제", "정책", "세액", "공제",
  "글로벌", "기술", "공격",
  // "AI 기반 X" 보완 단어: AI_GENERIC_PREFIX_RE로 이관 → 비AI 접두어 복합구는 필터 제외
  // 예: "AI 오케스트레이션" → 필터됨, "LangChain 오케스트레이션" → 통과
  // English generic nouns missing from above (cause AI-powered X phrases to slip through)
  "knowledge", "document", "documents", "healthcare", "efficiency",
  "voice", "assistant", "assistants", "orchestration", "article", "articles",
  "processing", "workflow", "workflows", "automation", "productivity",
  "management", "monitoring", "optimization", "generation", "solutions",
  "multi", "native", "driven", "powered", "based", "enabled",
  // 추상 개념어 방지: 아래 단어들이 복합구 전체를 구성하면 generic으로 분류
  // "AI 에이전트 CLI 도구", "에이전틱 하네스", "루프 엔지니어링", "AI 컨텍스트 레이어" 등을 잡아냄
  // 단독으로는 필터되지 않으며, 다른 generic 단어와 함께 구성된 경우에만 작동
  "하네스", "런타임", "레이어", "도구", "가이드",
  "에이전틱", "컨텍스트", "루프", "구현", "cli",
  "코딩", "효율성", "rag", "mcp",
]);

// 전치사/관사: 의미 없는 1-2자 기능어 (ai, ml 같은 기술 약어는 별도 GENERIC_WORDS로 처리)
const FUNCTION_WORDS = new Set(["a", "an", "in", "of", "at", "to", "by", "on", "as", "or"]);

/** 복합 구(2단어 이상)의 모든 유의미한 단어가 generic이면 true.
 *  전치사/관사만 제거하고, ai·ml 같은 2자 기술 약어는 GENERIC_WORDS에서 처리. */
function isAllGenericPhrase(keyword: string): boolean {
  const words = keyword
    .toLowerCase()
    .replace(/[-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 1 && !FUNCTION_WORDS.has(w));
  if (words.length < 2) return false;
  return words.every((w) => GENERIC_WORDS.has(w));
}

// "AI Agent / AI 에이전트" 접두사 패턴: LLM이 빈번하게 생성하는 generic prefix.
// 뒤에 오는 단어들이 모두 generic이면 제거.
const AI_AGENT_PREFIX_RE = /^ai[\s-](?:agent[s]?|에이전트)\s*/i;

/** "AI Agent X" 또는 "AI 에이전트 X" 패턴에서 X가 proper noun 없이 descriptive하면 true */
function isGenericAiAgentPhrase(keyword: string): boolean {
  if (!AI_AGENT_PREFIX_RE.test(keyword)) return false;
  const remainder = keyword.replace(AI_AGENT_PREFIX_RE, "").trim();
  if (!remainder) return true;
  const words = remainder
    .toLowerCase()
    .replace(/[-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  return words.every((w) => GENERIC_WORDS.has(w));
}

// ─── "AI 기반/모델/투자/학습용 X" generic prefix filter ─────────────────────
const AI_GENERIC_PREFIX_RE = /^ai[\s-](?:기반|모델|투자|학습용|활용|powered|based|driven|enabled|어시스턴트|오케스트레이션|문서|다중|기사|처리|헬스케어|효율성|지식|document|healthcare|voice|orchestration|article|workflow|productivity|efficiency|automation|management|monitoring|optimization)\s*/i;

function isGenericAiPrefixPhrase(keyword: string): boolean {
  if (!AI_GENERIC_PREFIX_RE.test(keyword)) return false;
  const remainder = keyword.replace(AI_GENERIC_PREFIX_RE, "").trim();
  if (!remainder) return true;
  const words = remainder.toLowerCase().replace(/[-]/g, " ").split(/\s+/).filter((w) => w.length >= 2);
  return words.every((w) => GENERIC_WORDS.has(w));
}

// ─── 4단어 초과 verbose 키워드 드롭 ──────────────────────────────────────────
function isTooVerbose(keyword: string): boolean {
  const PARTICLES = new Set(["의","에","를","을","이","가","와","과","및","for","the","a","an","of","in","to"]);
  const words = keyword.split(/\s+/).filter((w) => w.length >= 2 && !PARTICLES.has(w.toLowerCase()));
  return words.length > 4;
}

// ─── 기사 제목(헤드라인) 패턴 감지 ──────────────────────────────────────────
function isArticleHeadline(keyword: string): boolean {
  if (/[했한된할될]다/.test(keyword)) return true;       // 한국어 문장 종결어미
  if (/["'「」『』]/.test(keyword)) return true;          // 인용부호
  if (/\d+\s*[종개건가지]/.test(keyword)) return true;   // "53종", "10개"
  return false;
}

// ─── 미디어 매체명 필터 (뉴스 소스명이 키워드로 추출되는 것을 방지) ──────────
const MEDIA_OUTLETS = new Set([
  "techcrunch", "the verge", "wired", "engadget", "venturebeat",
  "arstechnica", "ars technica", "the information", "bloomberg", "reuters",
  "bbc", "cnn", "nytimes", "washington post", "hacker news", "hackernews",
  "reddit", "youtube", "twitter", "linkedin", "producthunt", "product hunt",
  "geekwire", "zdnet", "cnet", "techradar", "geeknews", "zdnet korea",
  "mit technology review", "ben's bites", "semianalysis", "latent space",
]);

function isMediaOutlet(keyword: string): boolean {
  const lower = keyword.toLowerCase();
  return [...MEDIA_OUTLETS].some(
    (outlet) => lower === outlet || lower.startsWith(outlet + " ") || lower.endsWith(" " + outlet)
  );
}

// ─── 비AI 토픽 하드 필터 ────────────────────────────────────────────────────
const NON_AI_TOPICS = new Set([
  "euv", "세차장", "cctv", "세액공제", "gdp",
  "부동산", "자동차", "레이트 리밋", "rate limit",
]);

function isNonAiTopic(keyword: string): boolean {
  const lower = keyword.toLowerCase();
  return [...NON_AI_TOPICS].some((t) => lower.includes(t));
}

// ─── GitHub owner/repo slug 감지 ────────────────────────────────────────────
function isGithubRepoSlug(keyword: string): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(keyword.trim());
}

// ─── 한국어 음차 잔여 감지 ──────────────────────────────────────────────────
function hasKoreanTransliteration(keyword: string): boolean {
  const tokens = keyword.split(/\s+/);
  for (const token of tokens) {
    if (/[a-zA-Z]/.test(token) && /[\uAC00-\uD7AF]/.test(token) && token.includes("-")) return true;
  }
  return false;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface KeywordCandidate {
  /** Separate from trusted domains and matchedItems; at most one per boost site. */
  supplementalCount?: number;
  text: string;
  count: number;
  domains: Set<string>;
  matchedItems: Set<number>;
  latestAt: Date;
  tier: string;
  domainBonus: number;
  authorityOverride: number;
}

export interface NormalizedKeyword {
  keywordId: string;   // canonical ID (slug)
  keyword: string;     // 표시용 문자열
  aliases: string[];
  candidates: KeywordCandidate;
}

const HANGUL_RE_CHAR = /[\uAC00-\uD7AF\u3130-\u318F\u1100-\u11FF]/;
const ASCII_RE_CHAR = /[a-z]/i;
const MINOR_VARIANT_WORDS = new Set([
  "small", "mini", "micro", "lite", "base", "core",
  "pro", "plus", "max", "large", "turbo",
  "스몰", "미니", "라이트", "베이스", "프로", "플러스", "맥스", "라지",
]);
const CONTEXT_HEAD_HINTS = new Set([
  "mode", "modes", "feature", "features", "assistant", "assistants",
  "workflow", "workflows", "plugin", "plugins", "extension", "extensions",
  "integration", "integrations", "capability", "capabilities",
  "voice", "audio", "chat", "agent", "agents",
  "모드", "기능", "업데이트", "연동", "통합", "보이스", "음성", "도우미",
]);
const CONTEXT_HEAD_SUFFIX_RE = /(mode|feature|assistant|workflow|plugin|extension|integration|capability|voice|audio|chat|agent|모드|기능|업데이트|연동|통합|보이스|음성)$/i;

function hasHangulChars(text: string): boolean {
  return HANGUL_RE_CHAR.test(text);
}

function hasAsciiChars(text: string): boolean {
  return ASCII_RE_CHAR.test(text);
}

function tokenizeKeyword(text: string): string[] {
  return normalizeKeywordSurface(text).split(/\s+/).filter(Boolean);
}

function isContextHeadToken(token: string): boolean {
  if (!token) return false;
  return CONTEXT_HEAD_HINTS.has(token) || CONTEXT_HEAD_SUFFIX_RE.test(token);
}

function extractAnchorLikeTokensFromKeyword(text: string): string[] {
  return tokenizeKeyword(text).filter((token) => {
    if (token.length < 2) return false;
    if (GENERIC_WORDS.has(token)) return false;
    if (FUNCTION_WORDS.has(token)) return false;
    if (MATCH_STOPWORDS.has(token)) return false;
    if (isContextHeadToken(token)) return false;
    return /[a-z0-9\uAC00-\uD7AF]/i.test(token);
  });
}

function isContextDependentKeyword(text: string): boolean {
  const tokens = tokenizeKeyword(text);
  if (tokens.length === 0) return false;
  const anchorTokens = extractAnchorLikeTokensFromKeyword(text);
  if (anchorTokens.length > 0) return false;

  if (tokens.every((token) => isContextHeadToken(token))) return true;
  if (tokens.length === 2 && GENERIC_WORDS.has(tokens[0]) && isContextHeadToken(tokens[1])) return true;
  return false;
}

function getSetIntersectionSize<T>(a: Set<T>, b: Set<T>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const value of small) {
    if (large.has(value)) intersection++;
  }
  return intersection;
}

function buildContextEnrichedKeyword(anchorKeyword: string, headKeyword: string): string {
  const anchor = anchorKeyword.trim();
  const head = headKeyword.trim();
  if (!anchor) return head;
  if (!head) return anchor;

  const anchorNormalized = normalizeKeywordSurface(anchor);
  const headNormalized = normalizeKeywordSurface(head);
  if (anchorNormalized.includes(headNormalized)) return anchor;
  if (headNormalized.includes(anchorNormalized)) return head;
  return `${anchor} ${head}`.replace(/\s+/g, " ").trim();
}

function cloneCandidate(candidate: KeywordCandidate): KeywordCandidate {
  return {
    ...candidate,
    domains: new Set(candidate.domains),
    matchedItems: new Set(candidate.matchedItems),
  };
}

// ─── LLM Extraction Prompt ──────────────────────────────────────────────────

const EXTRACTION_PROMPT = `You are a keyword extractor for a developer-focused AI trend tracker.
Target audience: developers who use AI coding tools (Cursor, Claude Code, Copilot, Windsurf).

You will receive numbered news article titles with [TIER] prefixes indicating source authority.

## YOUR TASK
Extract concise, search-friendly trending keywords. Each keyword should be something a developer might type into a search engine.

## KEYWORD FORMAT
1. Keep keywords SHORT: 1-3 words ideal, 4 words maximum.
2. Prefer: product names, tool names, version releases, named initiatives, specific APIs.
3. Good: "Electrobun", "gpt-realtime-1.5 API", "Ladybird Rust", "OpenClaw Stella", "Pixel Agents"
4. Bad: "Claude가 우리 스타트업을 죽였다" (headline), "AI 기반 프로젝트 설계 에이전트" (verbose/generic)

## LANGUAGE RULES — CRITICAL
- Copy English product/model/API names and versions exactly from the cited titles. Do not autocorrect brand spelling.
  CORRECT: "gpt-realtime-1.5"  WRONG: "gpt-리얼타임-1.5"
  CORRECT: "Claude Code"       WRONG: "클로드 코드"
- Korean ONLY for short action/context suffixes (1-2 words):
  "Hetzner 가격 인상", "Codex 하네스 활용", "AI 노트테이커"
- NEVER transliterate English to Korean phonetic (음차).

## EXTRACT
- New product/tool launches (Electrobun, ProducerAI, OpenClaw Stella)
- API or model releases (gpt-realtime-1.5 API, Gemini 2.5 Pro)
- Named initiatives (OpenAI Frontier Alliance, Google Cloud AI)
- Developer tool integrations and new features (Cursor AI 검색, Windsurf Cascade)
- Infrastructure changes relevant to developers (Hetzner 가격 인상)

## SKIP — DO NOT EXTRACT
- Article headlines or clickbait (anything reading like a sentence)
- Generic AI: "AI 기반 X", "AI 모델 X", "AI 투자 X", "AI 학습용 X"
- Generic category descriptors with no specific subject: "AI-powered assistant", "AI agent skills", "AI document assistant", "knowledge platform", "MCP server" (when no specific new version/spec)
- Generic method/howto descriptions: "하네스 활용" (how to use X), "RAG 구현" (implement RAG), "AI 에이전트 CLI 도구" (category description), "루프 엔지니어링" (abstract technique)
- GitHub repo slug names in kebab-case: "mcp-gateway-registry", "laravel-fastapi-demo", "claude-code-session-bridge"
- Generic abbreviations alone: "AI", "ML", "DL", "LLM", "NLP"
- Policy, regulation, tax, GDP, market analysis
- Non-AI topics: hardware manufacturing, automotive, CCTV, construction
- Company name alone without product/event ("OpenAI", "Google", "Anthropic")
- News media outlet names ("TechCrunch", "The Verge", "Wired", "VentureBeat", "Ars Technica")
- More than 4 words = too long

## SELF-CHECK before adding each keyword
Ask: "Could a developer have searched this exact phrase 6 months ago and gotten equally relevant results?"
If YES → SKIP (it is evergreen/perennial, not trending). Only keep keywords that are clearly anchored to something NEW happening right now.

## DUPLICATES
Same topic different phrasing → extract ONE keyword only.
"Ladybird Rust 채택" + "Ladybird Rust 도입" → "Ladybird Rust"
Different version, tier or product word → SEPARATE keywords. Keep them in the name.
"GPT-6 Sol" and "GPT-6 Luna", "Gemini CLI" and "Gemini Robotics" are different topics.

## SOURCES
"sources" = the numbers of the title lines this keyword comes from (1-5 numbers).
List only titles that are actually ABOUT the keyword, not titles that merely mention it.
"aliases" = other spellings of the SAME thing only. Never a broader or narrower name.

Extract 20-35 keywords. Quality over quantity.

Return JSON array only:
[
  {"keyword": "gpt-realtime-1.5 API", "aliases": ["GPT Realtime 1.5 API"], "sources": [3, 17]},
  {"keyword": "Electrobun", "aliases": ["electrobun"], "sources": [8]}
]`;

// ─── Title Batching ─────────────────────────────────────────────────────────

const MAX_TITLES_PER_BATCH = 200;

const TIER_ORDER: Record<string, number> = {
  P0_CURATED: 0,
  P1_CONTEXT: 1,
  P2_RAW: 2,
  COMMUNITY: 3,
};

interface TitleEntry {
  index: number;
  title: string;
  tier: string;
  sourceDomain: string;
}

function prepareTitleBatches(items: RssItem[]): TitleEntry[][] {
  // 제목 중복 제거 (trim + lowercase 기준)
  const seen = new Set<string>();
  const unique: TitleEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    if (isKeywordBoostOnly(items[i])) continue;
    const key = items[i].title.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      index: i,
      title: items[i].title.trim(),
      tier: items[i].tier,
      sourceDomain: items[i].sourceDomain,
    });
  }

  // tier 우선순위 정렬 (P0 → P1 → P2 → COMMUNITY)
  unique.sort((a, b) => (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9));

  // 배치 분할
  const batches: TitleEntry[][] = [];
  for (let i = 0; i < unique.length; i += MAX_TITLES_PER_BATCH) {
    batches.push(unique.slice(i, i + MAX_TITLES_PER_BATCH));
  }
  return batches;
}

function formatBatchForLLM(batch: TitleEntry[]): string {
  return batch
    .map((entry, i) => `${i + 1}. [${entry.tier}] ${entry.title}`)
    .join("\n");
}

// ─── LLM Keyword Extraction ────────────────────────────────────────────────

interface LLMKeyword {
  keyword: string;
  aliases: string[];
  /** AI가 이 키워드를 뽑았다고 적은 기사(items의 위치). 확인을 거쳐야 근거가 된다. */
  sourceItems?: number[];
}

/** AI가 적은 줄 번호를 기사 위치로 바꾼다. 범위를 벗어난 번호는 버린다. */
function resolveSourceItems(raw: unknown, batch: readonly TitleEntry[]): number[] {
  if (!Array.isArray(raw)) return [];
  const indexes = raw
    .map((line) => (Number.isInteger(line) ? batch[(line as number) - 1]?.index : undefined))
    .filter((index): index is number => index !== undefined);
  return [...new Set(indexes)].slice(0, 5);
}

function mergeSourceItems(...keywords: readonly LLMKeyword[]): number[] {
  return [...new Set(keywords.flatMap((keyword) => keyword.sourceItems ?? []))];
}

// JSON syntax alone does not ensure a text label. Reject unusable values before
// case folding and persistence (PostgreSQL text cannot contain a null byte).
function validLabel(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0") && value.isWellFormed();
}

async function extractKeywordsViaLLM(
  batches: TitleEntry[][]
): Promise<LLMKeyword[]> {
  if (batches.length === 0) return [];

  const client = new OpenAI({ fetch: modelFetch });
  const allKeywords: LLMKeyword[] = [];

  for (const batch of batches) {
    const userContent = formatBatchForLLM(batch);
    try {
      const response = await measureCompletion(client.chat.completions.create({
        model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
        messages: [
          { role: "system", content: EXTRACTION_PROMPT },
          { role: "user", content: userContent },
        ],
        temperature: 0,
      }));

      const content = response.choices[0]?.message?.content ?? "[]";
      const jsonMatch = content.match(/\[[\s\S]*\]/);
      if (!jsonMatch) {
        console.warn("[keywords] LLM returned no JSON array, skipping batch");
        continue;
      }
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!validLabel(item?.keyword) || !Array.isArray(item.aliases)) continue;
          allKeywords.push({
            keyword: item.keyword.trim(),
            aliases: item.aliases.filter(validLabel),
            sourceItems: resolveSourceItems(item.sources, batch),
          });
        }
      }
    } catch (err) {
      console.warn("[keywords] LLM extraction failed for batch:", safeModelError(err));
    }
  }

  // 배치 간 중복 병합 (canonical lowercase 기준, aliases 합집합)
  const merged = new Map<string, LLMKeyword>();
  for (const kw of allKeywords) {
    const key = kw.keyword.toLowerCase();
    const existing = merged.get(key);
    if (existing) {
      const aliasSet = new Set([...existing.aliases, ...kw.aliases]);
      existing.aliases = [...aliasSet];
      existing.sourceItems = mergeSourceItems(existing, kw);
    } else {
      merged.set(key, { ...kw, aliases: [...kw.aliases] });
    }
  }

  const result = [...merged.values()];
  console.log(`[keywords] LLM extracted ${result.length} keywords`);

  // fallback: LLM이 아무것도 반환하지 않으면 regex 기반 추출
  if (result.length === 0) {
    console.warn("[keywords] LLM returned 0 keywords, using regex fallback");
    return regexFallbackExtract(batches);
  }

  return result;
}

function regexFallbackExtract(batches: TitleEntry[][]): LLMKeyword[] {
  const found = new Set<string>();
  for (const batch of batches) {
    for (const entry of batch) {
      const tokens = entry.title.split(/\s+/);
      for (const token of tokens) {
        // CamelCase: LangGraph, CrewAI
        if (/^[A-Z][a-z]+[A-Z]/.test(token)) found.add(token);
        // Model version pattern: GPT-4.1, Qwen2.5, Claude-3.5
        if (/^[A-Za-z]+-?\d+(\.\d+)?$/.test(token) && token.length >= 4) found.add(token);
      }
    }
  }
  return [...found].map((kw) => ({ keyword: kw, aliases: [kw.toLowerCase()] }));
}

// ─── Match Keywords to Items ────────────────────────────────────────────────

// 매칭 시 의미없는 접속사/전치사는 필수 단어에서 제외
const MATCH_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "was", "has",
  "new", "how", "via", "its", "into", "over", "under", "using", "based",
  "의", "에", "을", "를", "이", "가", "와", "과",
]);

/** 매칭된 기사 목록에서 점수 계산에 쓰는 값을 만든다. */
function buildCandidate(
  text: string,
  matchedItems: ReadonlySet<number>,
  items: readonly RssItem[]
): KeywordCandidate {
  const candidate: KeywordCandidate = {
    text,
    count: matchedItems.size,
    domains: new Set(),
    matchedItems: new Set(matchedItems),
    latestAt: new Date(0),
    tier: "P2_RAW",
    domainBonus: 0,
    authorityOverride: 0,
  };
  for (const index of matchedItems) {
    const item = items[index];
    candidate.domains.add(item.sourceDomain);
    if (item.publishedAt > candidate.latestAt) candidate.latestAt = item.publishedAt;
    if ((TIER_ORDER[item.tier] ?? 9) < (TIER_ORDER[candidate.tier] ?? 9)) candidate.tier = item.tier;
    for (const signal of item.rankingSignals ?? []) {
      candidate.domainBonus = Math.max(candidate.domainBonus, signal.domainBonus ?? 0);
      candidate.authorityOverride = Math.max(candidate.authorityOverride, signal.authorityOverride ?? 0);
    }
  }
  return candidate;
}

/**
 * 키워드마다 "그 소식을 다룬 글"만 고른다.
 *
 * 제목에 이름이 그대로 있으면 근거다. 요약에만 스치거나 낱말이 흩어진 글은, 키워드를 뽑은
 * AI가 바로 그 제목에서 뽑았다고 적은 경우에만 근거로 친다. 나머지는 버린다.
 */
export function matchKeywordsToItems(
  keywords: readonly LLMKeyword[],
  items: readonly RssItem[]
): Map<string, KeywordCandidate> {
  const result = new Map<string, KeywordCandidate>();
  const articles = items.map((item) => (isKeywordBoostOnly(item) ? null : prepareArticle(item)));

  for (const kw of keywords) {
    const names = buildEvidenceNames(kw.keyword, kw.aliases);
    const declared = new Set(kw.sourceItems ?? []);
    const matched = new Set<number>();

    articles.forEach((article, index) => {
      if (!article) return;
      const strength = classifyEvidence(names, article);
      if (
        strength === "title" ||
        (declared.has(index) && (strength === "mention" || sharesSpecificWord(names, article)))
      ) {
        matched.add(index);
      }
    });

    result.set(kw.keyword.toLowerCase(), buildCandidate(kw.keyword, matched, items));
  }

  return result;
}

// ─── Deduplication (trailing action word 병합) ──────────────────────────────

const TRAILING_ACTION_WORDS = new Set([
  "도입", "채택", "활용", "공개", "출시", "발표", "확대", "추진",
  "적용", "업데이트", "통합", "지원", "강화", "개선",
  "launch", "launched", "release", "released", "update", "updated",
  "adoption", "adopted", "integration", "integrated",
]);

export function deduplicateKeywords(keywords: readonly LLMKeyword[]): LLMKeyword[] {
  // "Ladybird Rust 도입"과 "Ladybird Rust 채택"은 한 소식이다. 버전·등급·제품 단어는 지우지 않는다.
  const topicKey = (text: string): string => {
    const words = text.trim().split(/\s+/);
    const hasAction = words.length >= 2 && TRAILING_ACTION_WORDS.has(words[words.length - 1].toLowerCase());
    return parseTopicIdentity(hasAction ? words.slice(0, -1).join(" ") : text).key;
  };
  const byTopic = new Map<string, LLMKeyword>();
  for (const kw of keywords) {
    const key = topicKey(kw.keyword);
    const existing = byTopic.get(key);
    if (existing && compareTopicNames(existing.keyword, kw.keyword) !== "different") {
      existing.aliases = [...new Set([...existing.aliases, ...kw.aliases, kw.keyword])];
      existing.sourceItems = mergeSourceItems(existing, kw);
    } else {
      byTopic.set(existing ? `${key}|${kw.keyword.toLowerCase()}` : key, { ...kw, aliases: [...kw.aliases] });
    }
  }
  return [...byTopic.values()];
}

interface KeywordScripts {
  hasHangul: boolean;
  hasAscii: boolean;
}

function jaccardOverlap(a: Set<number>, b: Set<number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const intersection = getSetIntersectionSize(a, b);
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

function readKeywordScripts(keyword: LLMKeyword): KeywordScripts {
  const texts = [keyword.keyword, ...keyword.aliases];
  return { hasHangul: texts.some(hasHangulChars), hasAscii: texts.some(hasAsciiChars) };
}

function chooseCanonicalKeyword(
  entries: Array<{ keyword: LLMKeyword; candidate: KeywordCandidate; scripts: KeywordScripts }>
): string {
  const sorted = [...entries].sort((a, b) => {
    const aNormalized = normalizeKeywordSurface(a.keyword.keyword);
    const bNormalized = normalizeKeywordSurface(b.keyword.keyword);
    const aAnchorTokens = extractAnchorLikeTokensFromKeyword(a.keyword.keyword).length;
    const bAnchorTokens = extractAnchorLikeTokensFromKeyword(b.keyword.keyword).length;
    const aContextDependent = isContextDependentKeyword(a.keyword.keyword);
    const bContextDependent = isContextDependentKeyword(b.keyword.keyword);
    const aLastWord = (() => {
      const words = aNormalized.split(/\s+/);
      return words[words.length - 1] ?? "";
    })();
    const bLastWord = (() => {
      const words = bNormalized.split(/\s+/);
      return words[words.length - 1] ?? "";
    })();

    const scoreA =
      (a.scripts.hasAscii ? 40 : 0) +
      (!a.scripts.hasHangul ? 10 : 0) +
      (/[a-z]\s+\d+(?:\.\d+)?/i.test(aNormalized) ? 8 : 0) +
      Math.min(aAnchorTokens, 4) * 5 +
      Math.min(a.candidate.matchedItems.size, 20) +
      (a.candidate.tier === "P0_CURATED" ? 4 : 0) -
      (aContextDependent ? 14 : 0) -
      (MINOR_VARIANT_WORDS.has(aLastWord) ? 6 : 0);
    const scoreB =
      (b.scripts.hasAscii ? 40 : 0) +
      (!b.scripts.hasHangul ? 10 : 0) +
      (/[a-z]\s+\d+(?:\.\d+)?/i.test(bNormalized) ? 8 : 0) +
      Math.min(bAnchorTokens, 4) * 5 +
      Math.min(b.candidate.matchedItems.size, 20) +
      (b.candidate.tier === "P0_CURATED" ? 4 : 0) -
      (bContextDependent ? 14 : 0) -
      (MINOR_VARIANT_WORDS.has(bLastWord) ? 6 : 0);

    if (scoreA !== scoreB) return scoreB - scoreA;
    if (aAnchorTokens !== bAnchorTokens) return bAnchorTokens - aAnchorTokens;
    if (aNormalized.length !== bNormalized.length) return aNormalized.length - bNormalized.length;
    return a.keyword.keyword.localeCompare(b.keyword.keyword);
  });

  return sorted[0]?.keyword.keyword ?? entries[0]?.keyword.keyword ?? "";
}

function mergeKeywordCandidates(
  canonicalText: string,
  entries: Array<{ candidate: KeywordCandidate }>
): KeywordCandidate {
  const domains = new Set<string>();
  const matchedItems = new Set<number>();
  let latestAt = new Date(0);
  let tier = "P2_RAW";

  for (const entry of entries) {
    for (const domain of entry.candidate.domains) domains.add(domain);
    for (const idx of entry.candidate.matchedItems) matchedItems.add(idx);
    if (entry.candidate.latestAt > latestAt) latestAt = entry.candidate.latestAt;
    if ((TIER_ORDER[entry.candidate.tier] ?? 9) < (TIER_ORDER[tier] ?? 9)) {
      tier = entry.candidate.tier;
    }
  }

  return {
    text: canonicalText,
    count: matchedItems.size,
    domains,
    matchedItems,
    latestAt,
    tier,
    domainBonus: Math.max(0, ...entries.map((entry) => entry.candidate.domainBonus)),
    authorityOverride: Math.max(
      0,
      ...entries.map((entry) => entry.candidate.authorityOverride)
    ),
  };
}

/**
 * 같은 회차에서 두 키워드를 한 소식으로 합칠지 정한다. 이름이 어긋나면(버전, 등급, 제품 단어)
 * 기사가 겹쳐도 합치지 않는다. 한 기사가 여러 제품을 함께 다루는 일이 흔하기 때문이다.
 */
export function shouldMergeKeywordEntries(
  left: { keyword: Pick<LLMKeyword, "keyword">; candidate: KeywordCandidate },
  right: { keyword: Pick<LLMKeyword, "keyword">; candidate: KeywordCandidate }
): boolean {
  const relation = compareTopicNames(left.keyword.keyword, right.keyword.keyword);
  if (relation === "same") return true;
  if (relation === "different") return false;

  const overlap = jaccardOverlap(left.candidate.matchedItems, right.candidate.matchedItems);
  if (relation === "related") return overlap >= 0.8;
  // 이름으로 알 수 없으면 두 건 이상을 똑같이 다룰 때만 합친다. 여러 소식을 묶어 전하는
  // 뉴스레터 한 건 때문에 남남인 소식이 합쳐지지 않게 한다.
  const shared = getSetIntersectionSize(left.candidate.matchedItems, right.candidate.matchedItems);
  return shared >= 2 && overlap >= 0.8;
}

function normalizeAlias(alias: string): string {
  return alias.normalize("NFKC").trim();
}

function consolidateKeywordVariants(
  keywords: LLMKeyword[],
  candidateMap: Map<string, KeywordCandidate>
): { keywords: LLMKeyword[]; candidateMap: Map<string, KeywordCandidate> } {
  if (keywords.length <= 1) return { keywords, candidateMap };

  const entries = keywords.map((keyword) => ({
    keyword,
    candidate: candidateMap.get(keyword.keyword.toLowerCase()) ?? {
      text: keyword.keyword,
      count: 0,
      domains: new Set<string>(),
      matchedItems: new Set<number>(),
      latestAt: new Date(0),
      tier: "P2_RAW",
      domainBonus: 0,
      authorityOverride: 0,
    },
    scripts: readKeywordScripts(keyword),
  }));

  const grouped: Array<typeof entries> = [];
  for (const entry of entries) {
    // "GPT-6"를 다리 삼아 "GPT-6 Sol"과 "GPT-6 Luna"가 한 묶음이 되지 않도록 전원과 비교한다.
    const group = grouped.find(
      (members) =>
        members.some((member) => shouldMergeKeywordEntries(member, entry)) &&
        members.every(
          (member) => compareTopicNames(member.keyword.keyword, entry.keyword.keyword) !== "different"
        )
    );
    if (group) group.push(entry);
    else grouped.push([entry]);
  }

  const mergedKeywords: LLMKeyword[] = [];
  const mergedCandidates = new Map<string, KeywordCandidate>();

  for (const group of grouped) {
    const canonicalKeyword = chooseCanonicalKeyword(group);
    const mergedCandidate = mergeKeywordCandidates(canonicalKeyword, group);

    const aliasByKey = new Map<string, string>();
    const canonicalKey = normalizeKeywordSurface(canonicalKeyword);
    for (const entry of group) {
      for (const alias of [entry.keyword.keyword, ...entry.keyword.aliases]) {
        const cleaned = normalizeAlias(alias);
        if (!cleaned) continue;
        const key = normalizeKeywordSurface(cleaned);
        if (!key || key === canonicalKey) continue;
        if (!aliasByKey.has(key)) aliasByKey.set(key, cleaned);
      }
    }

    const keywordItem: LLMKeyword = {
      keyword: canonicalKeyword,
      aliases: [...aliasByKey.values()],
      sourceItems: mergeSourceItems(...group.map((entry) => entry.keyword)),
    };

    const existing = mergedCandidates.get(canonicalKeyword.toLowerCase());
    if (existing) {
      for (const domain of mergedCandidate.domains) existing.domains.add(domain);
      for (const idx of mergedCandidate.matchedItems) existing.matchedItems.add(idx);
      existing.count = existing.matchedItems.size;
      if (mergedCandidate.latestAt > existing.latestAt) existing.latestAt = mergedCandidate.latestAt;
      if ((TIER_ORDER[mergedCandidate.tier] ?? 9) < (TIER_ORDER[existing.tier] ?? 9)) {
        existing.tier = mergedCandidate.tier;
      }
    } else {
      mergedKeywords.push(keywordItem);
      mergedCandidates.set(canonicalKeyword.toLowerCase(), mergedCandidate);
    }
  }

  return {
    keywords: mergedKeywords,
    candidateMap: mergedCandidates,
  };
}

// ─── LLM Semantic Clustering ────────────────────────────────────────────────
// 표면적으로 다르지만 같은 이벤트/토픽을 가리키는 키워드를 LLM으로 병합한다.
// consolidateKeywordVariants(표면 유사도) 이후 실행.

const SEMANTIC_MERGE_PROMPT = `You merge keywords that refer to the SAME event, product, or topic.

## Rules
- Group keywords ONLY if they clearly describe the same specific event/product/announcement.
- Do NOT group keywords just because they are in the same domain (e.g. "GPT-5" and "OpenAI DevDay" are separate).
- Different versions, tiers or product words are DIFFERENT: "GPT-6 Sol" / "GPT-6 Luna", "Codex CLI 0.163" / "Codex CLI 0.157", "Gemini CLI" / "Gemini Robotics".
- Each group must have a "canonical" keyword (the clearest, most specific one) and "merge" (the rest).
- Only output groups with 2+ keywords. Singletons are omitted.

## Input
A JSON array of keyword strings.

## Output
Return JSON array only:
[
  {"canonical": "Claude 4 Opus", "merge": ["Anthropic 신모델", "claude-opus-4-20250514"]},
  {"canonical": "Gemini 2.5 Pro", "merge": ["Google Gemini 업데이트"]}
]

If no keywords should be merged, return: []`;

/** AI가 "같은 소식"이라고 한 짝을 그대로 믿지 않는다. 이름이 어긋나면 거절하고, 애매하면 기사가 절반 이상 겹쳐야 한다. */
export function canAbsorbByMeaning(
  canonical: string,
  other: string,
  candidateMap: ReadonlyMap<string, KeywordCandidate>
): boolean {
  const relation = compareTopicNames(canonical, other);
  if (relation === "same") return true;
  if (relation === "different") return false;
  const left = candidateMap.get(canonical)?.matchedItems ?? new Set<number>();
  const right = candidateMap.get(other)?.matchedItems ?? new Set<number>();
  return jaccardOverlap(left, right) >= 0.5;
}

async function semanticMergeKeywords(
  keywords: LLMKeyword[],
  candidateMap: Map<string, KeywordCandidate>
): Promise<{ keywords: LLMKeyword[]; candidateMap: Map<string, KeywordCandidate> }> {
  if (keywords.length <= 3) return { keywords, candidateMap };

  const keywordTexts = keywords.map((kw) => kw.keyword);
  const client = new OpenAI({ fetch: modelFetch });

  try {
    const response = await measureCompletion(client.chat.completions.create({
      model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
      messages: [
        { role: "system", content: SEMANTIC_MERGE_PROMPT },
        { role: "user", content: JSON.stringify(keywordTexts) },
      ],
      temperature: 0,
    }));

    const content = response.choices[0]?.message?.content ?? "[]";
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return { keywords, candidateMap };

    const groups: Array<{ canonical: string; merge: string[] }> = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(groups) || groups.length === 0) return { keywords, candidateMap };

    // 병합 대상 매핑: mergedKeyword → canonicalKeyword
    const mergeTarget = new Map<string, string>();
    for (const group of groups) {
      if (!group.canonical || !Array.isArray(group.merge)) continue;
      // canonical이 실제 키워드 목록에 있는지 확인
      const canonicalLower = group.canonical.toLowerCase();
      const canonicalExists = keywords.some(
        (kw) => kw.keyword.toLowerCase() === canonicalLower
      );
      if (!canonicalExists) continue;

      for (const m of group.merge) {
        const mLower = m.toLowerCase();
        // merge 대상도 실제 키워드 목록에 있어야 하고, 이름이나 기사가 같은 소식임을 보여야 한다.
        if (
          mLower !== canonicalLower &&
          keywords.some((kw) => kw.keyword.toLowerCase() === mLower) &&
          canAbsorbByMeaning(canonicalLower, mLower, candidateMap)
        ) {
          mergeTarget.set(mLower, canonicalLower);
        }
      }
    }

    if (mergeTarget.size === 0) return { keywords, candidateMap };

    // 병합 실행
    const newCandidateMap = new Map(candidateMap);
    const outputKeywords: LLMKeyword[] = [];
    const consumed = new Set<string>();

    for (const kw of keywords) {
      const kwLower = kw.keyword.toLowerCase();

      // 이 키워드가 다른 키워드에 병합되어야 하면 스킵
      if (mergeTarget.has(kwLower)) {
        consumed.add(kwLower);
        continue;
      }

      // 이 키워드가 canonical이면 merge 대상들의 후보 데이터를 흡수
      const mergeSources = [...mergeTarget.entries()]
        .filter(([, target]) => target === kwLower)
        .map(([source]) => source);

      if (mergeSources.length > 0) {
        const canonicalCandidate = newCandidateMap.get(kwLower);
        if (canonicalCandidate) {
          const additionalAliases: string[] = [];
          for (const sourceKey of mergeSources) {
            const sourceCandidate = newCandidateMap.get(sourceKey);
            if (sourceCandidate) {
              for (const d of sourceCandidate.domains) canonicalCandidate.domains.add(d);
              for (const idx of sourceCandidate.matchedItems) canonicalCandidate.matchedItems.add(idx);
              if (sourceCandidate.latestAt > canonicalCandidate.latestAt) {
                canonicalCandidate.latestAt = sourceCandidate.latestAt;
              }
              if ((TIER_ORDER[sourceCandidate.tier] ?? 9) < (TIER_ORDER[canonicalCandidate.tier] ?? 9)) {
                canonicalCandidate.tier = sourceCandidate.tier;
              }
              canonicalCandidate.domainBonus = Math.max(canonicalCandidate.domainBonus, sourceCandidate.domainBonus);
              canonicalCandidate.authorityOverride = Math.max(canonicalCandidate.authorityOverride, sourceCandidate.authorityOverride);
            }
            // 병합된 키워드 텍스트를 alias로 추가
            const sourceKw = keywords.find((k) => k.keyword.toLowerCase() === sourceKey);
            if (sourceKw) {
              additionalAliases.push(sourceKw.keyword, ...sourceKw.aliases);
            }
          }
          canonicalCandidate.count = canonicalCandidate.matchedItems.size;

          // aliases 합치기
          const allAliases = new Set([...kw.aliases, ...additionalAliases]);
          outputKeywords.push({ ...kw, aliases: [...allAliases] });
        } else {
          outputKeywords.push(kw);
        }
      } else {
        outputKeywords.push(kw);
      }
    }

    console.log(
      `[keywords] Semantic merge: ${mergeTarget.size} keyword(s) absorbed into canonical forms`
    );

    return { keywords: outputKeywords, candidateMap: newCandidateMap };
  } catch (err) {
    console.warn("[keywords] Semantic merge LLM call failed, skipping:", safeModelError(err));
    return { keywords, candidateMap };
  }
}

function mergeCandidates(candidates: KeywordCandidate[], text: string): KeywordCandidate {
  const domains = new Set<string>();
  const matchedItems = new Set<number>();
  let latestAt = new Date(0);
  let tier = "P2_RAW";

  for (const candidate of candidates) {
    for (const domain of candidate.domains) domains.add(domain);
    for (const idx of candidate.matchedItems) matchedItems.add(idx);
    if (candidate.latestAt > latestAt) latestAt = candidate.latestAt;
    if ((TIER_ORDER[candidate.tier] ?? 9) < (TIER_ORDER[tier] ?? 9)) {
      tier = candidate.tier;
    }
  }

  return {
    text,
    count: matchedItems.size,
    domains,
    matchedItems,
    latestAt,
    tier,
    domainBonus: Math.max(0, ...candidates.map((candidate) => candidate.domainBonus)),
    authorityOverride: Math.max(
      0,
      ...candidates.map((candidate) => candidate.authorityOverride)
    ),
  };
}

function enrichContextDependentKeywords(
  keywords: LLMKeyword[],
  candidateMap: Map<string, KeywordCandidate>,
  items: readonly RssItem[]
): { keywords: LLMKeyword[]; candidateMap: Map<string, KeywordCandidate> } {
  type Entry = {
    keyword: LLMKeyword;
    candidate: KeywordCandidate;
    isContextDependent: boolean;
    anchorTokenCount: number;
  };

  const entries: Entry[] = keywords.map((keyword) => {
    const candidate = candidateMap.get(keyword.keyword.toLowerCase()) ?? {
      text: keyword.keyword,
      count: 0,
      domains: new Set<string>(),
      matchedItems: new Set<number>(),
      latestAt: new Date(0),
      tier: "P2_RAW",
      domainBonus: 0,
      authorityOverride: 0,
    };
    return {
      keyword,
      candidate: cloneCandidate(candidate),
      isContextDependent: isContextDependentKeyword(keyword.keyword),
      anchorTokenCount: extractAnchorLikeTokensFromKeyword(keyword.keyword).length,
    };
  });

  const nonContextEntries = entries.filter((entry) => !entry.isContextDependent);
  const outputKeywords = new Map<string, LLMKeyword>();
  const outputCandidates = new Map<string, KeywordCandidate>();

  const upsertOutput = (keyword: LLMKeyword, candidate: KeywordCandidate): void => {
    const key = keyword.keyword.toLowerCase();
    const existingKeyword = outputKeywords.get(key);
    const existingCandidate = outputCandidates.get(key);

    if (!existingKeyword || !existingCandidate) {
      outputKeywords.set(key, { keyword: keyword.keyword, aliases: [...new Set(keyword.aliases)] });
      outputCandidates.set(key, cloneCandidate(candidate));
      return;
    }

    existingKeyword.aliases = [...new Set([...existingKeyword.aliases, ...keyword.aliases])];
    outputCandidates.set(
      key,
      mergeCandidates([existingCandidate, candidate], existingKeyword.keyword)
    );
  };

  for (const entry of nonContextEntries) {
    upsertOutput(entry.keyword, entry.candidate);
  }

  for (const entry of entries) {
    if (!entry.isContextDependent) continue;

    let bestCompanion: Entry | null = null;
    let bestScore = -Infinity;

    for (const companion of nonContextEntries) {
      if (companion.keyword.keyword === entry.keyword.keyword) continue;
      if (companion.anchorTokenCount === 0) continue;

      const intersection = getSetIntersectionSize(
        entry.candidate.matchedItems,
        companion.candidate.matchedItems
      );
      const minIntersection = Math.max(1, Math.min(2, entry.candidate.count));
      if (intersection < minIntersection) continue;

      const overlap = jaccardOverlap(
        entry.candidate.matchedItems,
        companion.candidate.matchedItems
      );
      const overlapThreshold = entry.candidate.count <= 2 ? 0.35 : 0.45;
      if (overlap < overlapThreshold) continue;

      const score =
        overlap * 100 +
        intersection * 8 +
        Math.min(companion.candidate.domains.size, 8) * 2 +
        Math.min(companion.anchorTokenCount, 5) * 3 +
        (companion.candidate.tier === "P0_CURATED" ? 4 : 0);

      if (score > bestScore) {
        bestScore = score;
        bestCompanion = companion;
      }
    }

    if (!bestCompanion) {
      const strongStandalone =
        entry.candidate.count >= 4 && entry.candidate.domains.size >= 3;
      if (strongStandalone) {
        upsertOutput(entry.keyword, entry.candidate);
        console.log(`[keywords] KEEP(context_head_high_signal): "${entry.keyword.keyword}"`);
      } else {
        console.log(`[keywords] DROP(context_head_no_anchor): "${entry.keyword.keyword}"`);
      }
      continue;
    }

    const enrichedText = buildContextEnrichedKeyword(
      bestCompanion.keyword.keyword,
      entry.keyword.keyword
    );
    const companionNormalized = normalizeKeywordSurface(bestCompanion.keyword.keyword);
    const headNormalized = normalizeKeywordSurface(entry.keyword.keyword);

    if (companionNormalized.includes(headNormalized)) {
      upsertOutput(
        {
          keyword: bestCompanion.keyword.keyword,
          aliases: [...bestCompanion.keyword.aliases, entry.keyword.keyword, ...entry.keyword.aliases],
        },
        mergeCandidates([bestCompanion.candidate, entry.candidate], bestCompanion.keyword.keyword)
      );
      console.log(
        `[keywords] MERGE(context_head_into_companion): "${entry.keyword.keyword}" -> "${bestCompanion.keyword.keyword}"`
      );
      continue;
    }

    // 새로 만든 이름("Codex" + "voice mode")의 근거는 둘을 함께 다룬 글뿐이다.
    // 한쪽만 다룬 글과 짝의 별칭까지 물려주면 다른 소식이 근거로 섞인다.
    const enrichedKeyword: LLMKeyword = { keyword: enrichedText, aliases: [] };
    const companionItems = bestCompanion.candidate.matchedItems;
    const enrichedCandidate = buildCandidate(
      enrichedText,
      new Set([...entry.candidate.matchedItems].filter((index) => companionItems.has(index))),
      items
    );
    upsertOutput(enrichedKeyword, enrichedCandidate);
    console.log(
      `[keywords] ENRICH(context_head): "${entry.keyword.keyword}" + "${bestCompanion.keyword.keyword}" -> "${enrichedText}"`
    );
  }

  return {
    keywords: [...outputKeywords.values()],
    candidateMap: outputCandidates,
  };
}

function mergeNormalizedKeywordsById(items: NormalizedKeyword[]): NormalizedKeyword[] {
  const byId = new Map<string, NormalizedKeyword>();
  for (const item of items) {
    const existing = byId.get(item.keywordId);
    if (!existing) {
      byId.set(item.keywordId, {
        ...item,
        aliases: [...item.aliases],
        candidates: {
          ...item.candidates,
          domains: new Set(item.candidates.domains),
          matchedItems: new Set(item.candidates.matchedItems),
        },
      });
      continue;
    }

    const aliasSet = new Set<string>([...existing.aliases, ...item.aliases]);
    existing.aliases = [...aliasSet];

    for (const domain of item.candidates.domains) existing.candidates.domains.add(domain);
    for (const idx of item.candidates.matchedItems) existing.candidates.matchedItems.add(idx);
    existing.candidates.count = existing.candidates.matchedItems.size;
    if (item.candidates.latestAt > existing.candidates.latestAt) {
      existing.candidates.latestAt = item.candidates.latestAt;
    }
    if ((TIER_ORDER[item.candidates.tier] ?? 9) < (TIER_ORDER[existing.candidates.tier] ?? 9)) {
      existing.candidates.tier = item.candidates.tier;
    }
    existing.candidates.domainBonus = Math.max(
      existing.candidates.domainBonus,
      item.candidates.domainBonus
    );
    existing.candidates.authorityOverride = Math.max(
      existing.candidates.authorityOverride,
      item.candidates.authorityOverride
    );
  }

  return [...byId.values()];
}

// ─── Main: normalizeKeywords ────────────────────────────────────────────────

/** Apply after normal extraction/filtering: supplemental items cannot create a keyword. */
export function applyKeywordBoosts(
  keywords: NormalizedKeyword[],
  items: readonly RssItem[]
): NormalizedKeyword[] {
  const boosts = items.filter((item) => !!item.keywordBoostSource);
  return keywords.map((keyword) => {
    const terms = [keyword.keyword, ...keyword.aliases].map(normalizeBoostText).filter((term) => term.length >= 3);
    const sources = new Set<string>();
    for (const item of boosts) {
      const title = normalizeBoostText(item.title);
      if (terms.some((term) => {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(^|[^\\p{L}\\p{N}.])${escaped}($|[^\\p{L}\\p{N}.])`, "u").test(title);
      })) sources.add(item.keywordBoostSource!);
    }
    const supplementalCount = sources.size;
    if (!supplementalCount) return keyword;
    return {
      ...keyword,
      candidates: {
        ...keyword.candidates,
        count: keyword.candidates.count - (keyword.candidates.supplementalCount ?? 0) + supplementalCount,
        supplementalCount,
      },
    };
  });
}

function normalizeBoostText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[-_·]+/g, " ").replace(/\s+/g, " ").trim();
}

export async function normalizeKeywords(
  items: RssItem[],
  _options: { mode?: PipelineMode } = {}
): Promise<NormalizedKeyword[]> {
  // 1. 제목 배치 준비
  const batches = prepareTitleBatches(items);
  console.log(
    `[keywords] Prepared ${batches.length} batch(es) from ${items.length} items`
  );

  // 2. LLM 키워드 추출 + 중복 병합
  const rawLlmKeywords = await extractKeywordsViaLLM(batches);
  const dedupedLlmKeywords = deduplicateKeywords(rawLlmKeywords);
  console.log(`[keywords] After dedup: ${rawLlmKeywords.length} → ${dedupedLlmKeywords.length} keywords`);

  const preConsolidationCandidates = matchKeywordsToItems(dedupedLlmKeywords, items);
  const consolidated = consolidateKeywordVariants(dedupedLlmKeywords, preConsolidationCandidates);
  console.log(
    `[keywords] After consolidate: ${dedupedLlmKeywords.length} → ${consolidated.keywords.length} keywords`
  );

  // 2b. LLM 의미 클러스터링 — 표면이 다르지만 같은 이벤트/토픽 병합
  const semanticMerged = await semanticMergeKeywords(consolidated.keywords, consolidated.candidateMap);
  console.log(
    `[keywords] After semantic_merge: ${consolidated.keywords.length} → ${semanticMerged.keywords.length} keywords`
  );

  const llmKeywords = semanticMerged.keywords.filter((kw) => {
    if (!isExcludedKeyword(kw.keyword)) return true;
    console.log(`[keywords] DROP(exclusion): "${kw.keyword}"`);
    return false;
  });
  console.log(`[keywords] After exact_exclusion: ${semanticMerged.keywords.length} → ${llmKeywords.length} keywords`);

  const enriched = enrichContextDependentKeywords(llmKeywords, semanticMerged.candidateMap, items);
  console.log(
    `[keywords] After context_enrich: ${llmKeywords.length} → ${enriched.keywords.length} keywords`
  );

  // 3. 아이템 매칭 → scoring 메타데이터 복원
  const candidateMap = enriched.candidateMap;

  // 4. NormalizedKeyword 배열 구성 + GENERIC_TERMS 필터
  const result: NormalizedKeyword[] = [];
  console.log(`[keywords] --- Filtering pipeline (${enriched.keywords.length} candidates) ---`);

  for (const kw of enriched.keywords) {
    const candidate = candidateMap.get(kw.keyword.toLowerCase());

    if (!candidate || candidate.count === 0) {
      console.log(`[keywords] DROP(no_match)       : "${kw.keyword}"`);
      continue;
    }
    // 단일 소스 허용 폭을 넓혀 자동 키워드 소실을 방지
    const shouldDropSingleDomain =
      candidate.tier === "COMMUNITY" && candidate.count < 2;
    if (shouldDropSingleDomain) {
      console.log(`[keywords] DROP(single_domain)  : "${kw.keyword}" (domains=${candidate.domains.size})`);
      continue;
    }
    if (GENERIC_TERMS.has(kw.keyword.toLowerCase())) {
      console.log(`[keywords] DROP(generic_term)   : "${kw.keyword}"`);
      continue;
    }
    if (isAllGenericPhrase(kw.keyword)) {
      console.log(`[keywords] DROP(all_generic)    : "${kw.keyword}"`);
      continue;
    }
    if (isGenericAiAgentPhrase(kw.keyword)) {
      console.log(`[keywords] DROP(ai_agent_prefix): "${kw.keyword}"`);
      continue;
    }
    if (isGenericAiPrefixPhrase(kw.keyword)) {
      console.log(`[keywords] DROP(ai_prefix_generic): "${kw.keyword}"`);
      continue;
    }
    if (isTooVerbose(kw.keyword)) {
      console.log(`[keywords] DROP(too_verbose)    : "${kw.keyword}"`);
      continue;
    }
    if (isArticleHeadline(kw.keyword)) {
      console.log(`[keywords] DROP(article_headline): "${kw.keyword}"`);
      continue;
    }
    if (isNonAiTopic(kw.keyword)) {
      console.log(`[keywords] DROP(non_ai_topic)  : "${kw.keyword}"`);
      continue;
    }
    if (isMediaOutlet(kw.keyword)) {
      console.log(`[keywords] DROP(media_outlet)   : "${kw.keyword}"`);
      continue;
    }
    if (isGithubRepoSlug(kw.keyword)) {
      console.log(`[keywords] DROP(github_repo_slug): "${kw.keyword}"`);
      continue;
    }
    if (hasKoreanTransliteration(kw.keyword)) {
      console.log(`[keywords] DROP(korean_translit): "${kw.keyword}"`);
      continue;
    }

    console.log(`[keywords] KEEP (count=${candidate.count}, tier=${candidate.tier}): "${kw.keyword}"`);
    result.push({
      keywordId: buildKeywordId(kw.keyword),
      keyword: kw.keyword,
      // 저장되는 별칭은 다음 회차의 검색과 이름표에 쓰인다. 같은 소식의 다른 표기만 남긴다.
      aliases: kw.aliases.filter((alias) => isSameTopicName(kw.keyword, alias)),
      candidates: candidate,
    });
  }

  // Audience relevance: 바이브코더/생성형AI 타겟 적합도 필터링
  const relevanceFiltered = await filterByAudienceRelevance(result, items);
  console.log(
    `[keywords] After audience_relevance: ${result.length} → ${relevanceFiltered.length} keywords`
  );

  const mergedById = mergeNormalizedKeywordsById(relevanceFiltered);
  if (mergedById.length !== relevanceFiltered.length) {
    console.log(`[keywords] Merge by keywordId: ${relevanceFiltered.length} → ${mergedById.length}`);
  }

  console.log(
    `[keywords] Final: ${mergedById.length} keywords after matching and filtering`
  );
  return applyKeywordBoosts(mergedById, items);
}
