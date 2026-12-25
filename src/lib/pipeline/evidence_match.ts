import {
  compareTopicIdentities,
  isFillerWord,
  isGenericWord,
  isVendorWord,
  parseTopicIdentity,
  tokenizeName,
  unifySpelling,
  vendorOf,
  type NameToken,
  type TopicIdentity,
} from "./topic_identity";

/**
 * 기사가 그 소식을 다루는지에 대한 이름 기준 판정.
 *
 * - title: 제목에 이름이 그대로 있다. 근거로 바로 쓴다.
 * - mention: 요약에만 있거나, 제목에 낱말이 가까이 흩어져 있다. 확인을 거쳐야 근거가 된다.
 * - none: 근거가 아니다.
 */
export type EvidenceStrength = "title" | "mention" | "none";

interface EvidenceName {
  readonly identity: TopicIdentity;
  readonly words: readonly string[];
  readonly versions: readonly string[];
  /** 회사 이름을 떼면 흔한 말이 되는 이름은 기사에도 회사가 나와야 한다. */
  readonly requiredVendor: string | null;
  /** 한 낱말 이름은 흔한 낱말과 겹친다("FARM" ↔ "server farm"). 대문자로 시작할 때만 이름으로 본다. */
  readonly capitalized: string | null;
  /** 한글 꼬리말을 뗀 이름처럼 원래보다 헐거운 이름. 단독으로는 근거가 되지 못한다. */
  readonly loose: boolean;
}

export interface EvidenceArticle {
  readonly title: string;
  readonly summary: string;
}

interface PreparedText {
  readonly tokens: readonly NameToken[];
  readonly vendors: ReadonlySet<string>;
  readonly raw: string;
}

export interface PreparedArticle {
  readonly title: PreparedText;
  readonly summary: PreparedText;
}

const HANGUL_RE = /\p{Script=Hangul}/u;
// 흩어진 낱말을 한 소식으로 볼 수 있는 최대 거리(이름 낱말 수에 더하는 여유).
const SCATTER_SLACK = 3;

function prepareText(text: string): PreparedText {
  const tokens = tokenizeName(unifySpelling(text));
  const vendors = new Set<string>();
  for (const token of tokens) {
    const vendor = token.kind === "word" ? vendorOf(token.value) : null;
    if (vendor) vendors.add(vendor);
  }
  return { tokens, vendors, raw: text };
}

export function prepareArticle(article: EvidenceArticle): PreparedArticle {
  return { title: prepareText(article.title), summary: prepareText(article.summary) };
}

function toEvidenceName(identity: TopicIdentity, raw: string, loose: boolean): EvidenceName {
  // "Claude Opus 5.6"은 기사에서 "Opus 5.6"으로도 쓴다. 계열 이름만으로 회사와 제품이 정해진다.
  const lines = ["opus", "sonnet", "haiku", "fable"];
  const words = identity.words.some((word) => lines.includes(word))
    ? identity.words.filter((word) => word !== "claude")
    : identity.words;
  const vendorWritten = tokenizeName(unifySpelling(raw)).some(
    (token) => token.kind === "word" && isVendorWord(token.value)
  );
  const nameDecidesVendor = words.some((word) => vendorOf(word) !== null) || words !== identity.words;
  // "OpenAI Voyager"를 "Voyager 1호 탐사선" 기사와 잇지 않는다.
  const needsContext = identity.needsVendor || words.length === 1;
  return {
    identity,
    words,
    versions: identity.versions,
    requiredVendor: vendorWritten && !nameDecidesVendor && needsContext ? identity.vendor : null,
    capitalized:
      words.length === 1 && identity.versions.length === 0 && /^[a-z]+$/.test(words[0]) && /[A-Z]/.test(raw)
        ? words[0]
        : null,
    loose,
  };
}

/**
 * 키워드와, 같은 소식을 가리키는 별칭만 검색에 쓴다. "DeepSeek Harness"의 별칭으로
 * "DeepSeek"이 붙어 오면 DeepSeek 기사가 전부 근거가 되어 버리므로 넓은 이름은 버린다.
 */
export function buildEvidenceNames(keyword: string, aliases: readonly string[]): EvidenceName[] {
  const main = parseTopicIdentity(keyword);
  const names = new Map<string, EvidenceName>();
  const add = (raw: string, identity: TopicIdentity, loose: boolean): void => {
    if (identity.words.length === 0) return;
    if (!names.has(identity.key)) names.set(identity.key, toEvidenceName(identity, raw, loose));
  };
  add(keyword, main, false);

  for (const alias of aliases) {
    const identity = parseTopicIdentity(alias);
    const relation = compareTopicIdentities(main, identity);
    if (relation === "same") add(alias, identity, false);
    else if (relation === "related" && identity.words.length + identity.versions.length > main.words.length + main.versions.length) {
      add(alias, identity, false);
    } else if (relation === "unknown" && identity.words.some((word) => !isGenericWord(word))) {
      add(alias, identity, true);
    }
  }

  // "Hetzner 가격 인상"처럼 한글 꼬리말이 붙은 이름은 영문 기사에 그대로 나올 수 없다.
  const latinWords = main.words.filter((word) => !HANGUL_RE.test(word));
  if (latinWords.length > 0 && latinWords.length < main.words.length) {
    const raw = keyword.replace(/\p{Script=Hangul}+/gu, " ").replace(/\s+/g, " ").trim();
    add(raw, parseTopicIdentity(raw), true);
  }
  return [...names.values()];
}

function wordMatches(token: NameToken, word: string): boolean {
  if (token.kind !== "word") return false;
  if (token.value === word) return true;
  // 한글은 조사가 붙는다: "하네스를", "가격이"
  return HANGUL_RE.test(word) && word.length >= 2 && token.value.startsWith(word);
}

function hasCapitalized(raw: string, word: string): boolean {
  for (const match of raw.matchAll(new RegExp(`(?<![A-Za-z0-9])${word}(?![A-Za-z0-9])`, "gi"))) {
    if (/^[A-Z]/.test(match[0])) return true;
  }
  // 한글 표기("커서")나 붙여 쓴 이름은 대소문자를 따질 수 없다.
  return !new RegExp(word, "i").test(raw);
}

type DirectMatch = "full" | "unversioned" | "none";

/**
 * 이름의 낱말이 끊기지 않고 나오는 자리를 찾는다. 사이에 버전이나 "새로운, 출시" 같은 말은 끼어도 된다.
 * 이름에 버전이 있는데 글에는 버전이 아예 안 적혔으면 unversioned, 다른 버전이 적혔으면 none.
 */
function findDirect(text: PreparedText, name: EvidenceName): DirectMatch {
  let best: DirectMatch = "none";
  const { tokens } = text;
  if (name.capitalized && !hasCapitalized(text.raw, name.capitalized)) return "none";
  const compact = name.words.join("");
  for (let start = 0; start < tokens.length; start++) {
    if (tokens[start].kind !== "word") continue;
    let joined = "";
    let next = 0;
    const seenVersions: string[] = [];
    let end = start;
    for (; end < tokens.length; end++) {
      const token = tokens[end];
      if (token.kind === "version") {
        seenVersions.push(token.value);
        continue;
      }
      // 띄어쓰기만 다른 이름을 위해 이어 붙인 글자로 비교한다: "Open Spec" = "OpenSpec"
      const candidate = joined + token.value;
      if (compact.startsWith(candidate)) {
        joined = candidate;
        if (next < name.words.length && wordMatches(token, name.words[next])) next++;
        if (joined === compact) break;
        continue;
      }
      if (next < name.words.length && joined === name.words.slice(0, next).join("") && wordMatches(token, name.words[next])) {
        joined += name.words[next];
        next++;
        if (joined === compact) break;
        continue;
      }
      if (joined !== "" && (isFillerWord(token.value) || isVendorWord(token.value))) continue;
      break;
    }
    if (joined !== compact) continue;
    if (name.versions.length === 0) return "full";

    // 이름 바로 앞뒤에 붙은 버전까지 본다: "5.6 Opus", "Opus 5.6"
    const around = [...seenVersions];
    for (let index = end + 1; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.kind === "version") around.push(token.value);
      else if (!isFillerWord(token.value)) break;
    }
    for (let index = start - 1; index >= 0; index--) {
      const token = tokens[index];
      if (token.kind === "version") around.push(token.value);
      else if (!isFillerWord(token.value)) break;
    }
    if (name.versions.every((version) => around.includes(version))) return "full";
    if (around.length === 0) best = "unversioned";
  }
  return best;
}

/** 이름의 낱말과 버전이 모두 가까이 모여 있는지. 순서는 보지 않는다. */
function findScattered(text: PreparedText, name: EvidenceName): boolean {
  const required = name.words.length + name.versions.length;
  if (required < 2) return false;
  const span = required + SCATTER_SLACK;
  const tokens = text.tokens.filter((token) => token.kind === "version" || !isFillerWord(token.value));
  for (let start = 0; start < tokens.length; start++) {
    const window = tokens.slice(start, start + span);
    const words = name.words.every((word) => window.some((token) => wordMatches(token, word)));
    if (!words) continue;
    if (name.versions.every((version) => window.some((token) => token.kind === "version" && token.value === version))) {
      return true;
    }
  }
  return false;
}

/** 같은 제품의 다른 번호를 다룬 글: "v3.45.0" 소식에 붙은 "v3.44.0 출시" */
function coversOtherVersion(names: readonly EvidenceName[], article: PreparedArticle): boolean {
  const versions = names[0]?.versions ?? [];
  if (versions.length === 0) return false;
  const versionsIn = (text: PreparedText) =>
    text.tokens.filter((token) => token.kind === "version").map((token) => token.value);
  const inTitle = versionsIn(article.title);
  if (!inTitle.some((version) => version.includes("."))) return false;
  // "2.1"과 "2.1.347"은 자세히 적은 정도만 다를 수 있어 다른 번호로 보지 않는다.
  return ![...inTitle, ...versionsIn(article.summary)].some((found) =>
    versions.some((own) => `${found}.`.startsWith(`${own}.`) || `${own}.`.startsWith(`${found}.`))
  );
}

export function classifyEvidence(
  names: readonly EvidenceName[],
  article: PreparedArticle
): EvidenceStrength {
  if (coversOtherVersion(names, article)) return "none";
  let mentioned = false;
  for (const name of names) {
    if (
      name.requiredVendor !== null &&
      !article.title.vendors.has(name.requiredVendor) &&
      !article.summary.vendors.has(name.requiredVendor)
    ) {
      continue;
    }
    const inTitle = findDirect(article.title, name);
    if (inTitle === "full" && !name.loose) return "title";
    if (
      inTitle !== "none" ||
      findDirect(article.summary, name) === "full" ||
      findScattered(article.title, name)
    ) {
      mentioned = true;
    }
  }
  return mentioned ? "mention" : "none";
}

/**
 * 키워드를 뽑은 AI가 "이 제목에서 뽑았다"고 적은 기사를 그대로 믿지 않고 한 번 더 본다.
 * 제목이나 요약에 그 이름만의 낱말이 하나도 없으면 줄 번호를 잘못 적은 것이다.
 */
export function sharesSpecificWord(names: readonly EvidenceName[], article: PreparedArticle): boolean {
  if (coversOtherVersion(names, article)) return false;
  const tokens = [...article.title.tokens, ...article.summary.tokens];
  return names.some((name) => {
    if (name.words.length === 0) return false;
    const found = name.words.filter((word) => tokens.some((token) => wordMatches(token, word)));
    // "GPT-6 Cyber"에서 GPT만 겹치는 글은 아주 많다. 그 소식만의 낱말이 있어야 한다.
    if (found.some((word) => !isGenericWord(word) && vendorOf(word) === null)) return true;
    return found.length * 2 > name.words.length;
  });
}
