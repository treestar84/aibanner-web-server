import type { NormalizedKeyword } from "./keywords";
import { buildKeywordId } from "./keyword_slug";
import { compareTopicIdentities, isFillerWord, isGenericWord, parseTopicIdentity } from "./topic_identity";

/** 검색용 별칭(keyword_aliases)을 저장할 때 쓰는 표기 정리. */
export function normalizeAliasKey(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function compactAliasKey(text: string): string {
  return normalizeAliasKey(text).replace(/\s+/g, "");
}

export function buildAliasLookupKeys(text: string): string[] {
  const spaced = normalizeAliasKey(text);
  const compact = compactAliasKey(text);
  return [...new Set([spaced, compact])].filter((key) => key.length >= 2);
}

/** Only use positive evidence of distinct products. Do not penalize translations,
 * punctuation, acronyms, opaque legacy IDs, or versions of the same family. */
function unrelatedProduct(left: string, right: string): boolean {
  if (!/^[\x20-\x7e]+$/.test(left) || !/^[\x20-\x7e]+$/.test(right)) return false;
  const a = parseTopicIdentity(left), b = parseTopicIdentity(right);
  if ((a.vendor && a.vendor === b.vendor) || compareTopicIdentities(a, b) === "same") return false;
  const meaningful = (w: string) => w.length >= 3 && !isGenericWord(w) && !isFillerWord(w);
  const x = a.words.filter(meaningful), y = b.words.filter(meaningful);
  if (!x.length || !y.length) return false;
  return !x.some(w => y.some(v => v.includes(w) || w.includes(v)));
}

type RegisteredNames = {
  readonly keyword_id: string;
  readonly keyword: string;
  readonly registered_names?: readonly string[] | null;
};

/** Both spellings must be documented by a matching ID in the alias registry.
 * A historical alias alone or an opaque slug is not proof of a collision. */
function registeredFamilies(row: RegisteredNames) {
  const names = row.registered_names ?? [];
  if (names.length < 2) return null;
  const own = names.find(n => buildKeywordId(n) === row.keyword_id);
  if (!own) return null;
  const foreign = names.filter(n => n !== own && unrelatedProduct(n, own));
  return foreign.length ? { own, foreign } : null;
}

function nameOrVariant(name: string, family: string): boolean {
  const normalized = normalizeAliasKey(name);
  return normalized === family || normalized.startsWith(family + " ");
}

/** Applies only to alias matches. Direct and localized names always stay searchable. */
export function acceptsAliasMatch(
  row: RegisteredNames & { keyword_ko?: string | null; keyword_en?: string | null },
  query: string,
): boolean {
  const families = registeredFamilies(row);
  if (!families) return true;
  const { own, foreign } = families;
  const q = compactAliasKey(query);
  if ([row.keyword, row.keyword_ko, row.keyword_en].some(n => n && compactAliasKey(n).includes(q))) return true;
  // An obsolete foreign alias must not surface the original product, or vice versa.
  const wrong = foreign.some(n => nameOrVariant(row.keyword, n)) ? [own] : foreign;
  return !wrong.some(n => {
    const key = compactAliasKey(n);
    return key.includes(q) || q.includes(key);
  });
}

/** 과거 회차에 실제로 쓰인 이름과 그 이름표. */
export interface KeywordNameRecord {
  readonly keyword_id: string;
  readonly keyword: string;
  readonly last_seen_at: string;
  readonly registered_names?: readonly string[] | null;
}

/**
 * 이름표마다 "원래 무엇의 이름표인지"를 정하고, 비교용 이름 → 이름표 목록(최근 것 먼저)을 만든다.
 *
 * 예전에는 별칭이 하나만 겹쳐도 이름표를 이어 붙여서, 한 이름표 아래 여러 소식이 섞인 기록이
 * 남아 있다. 그런 이름표는 처음 만들어진 이름(이름에서 바로 나온 이름표와 같은 것)의 소식만
 * 이어받을 수 있다. 처음 이름이 기록에 없으면 이름들이 모두 같은 소식일 때만 믿는다.
 */
export function buildCanonicalIdIndex(
  records: readonly KeywordNameRecord[]
): ReadonlyMap<string, readonly string[]> {
  const byId = new Map<string, { founding: string | null; lastSeenByTopic: Map<string, number> }>();
  for (const record of records) {
    // A historic, exact slug spelling can survive longer than its first snapshot.
    if (registeredFamilies(record)?.foreign.some(name => nameOrVariant(record.keyword, name))) continue;
    const topic = parseTopicIdentity(record.keyword).key;
    const entry = byId.get(record.keyword_id) ?? { founding: null, lastSeenByTopic: new Map() };
    if (buildKeywordId(record.keyword) === record.keyword_id) entry.founding = topic;
    const seenAt = new Date(record.last_seen_at).getTime();
    entry.lastSeenByTopic.set(topic, Math.max(entry.lastSeenByTopic.get(topic) ?? 0, seenAt));
    byId.set(record.keyword_id, entry);
  }

  const byTopic = new Map<string, Array<{ id: string; seenAt: number }>>();
  for (const [id, entry] of byId) {
    const topic =
      entry.founding ?? (entry.lastSeenByTopic.size === 1 ? [...entry.lastSeenByTopic.keys()][0] : null);
    if (topic === null) continue;
    const ids = byTopic.get(topic) ?? [];
    ids.push({ id, seenAt: entry.lastSeenByTopic.get(topic) ?? 0 });
    byTopic.set(topic, ids);
  }

  return new Map(
    [...byTopic].map(([topic, ids]) => [
      topic,
      ids.sort((a, b) => b.seenAt - a.seenAt || a.id.localeCompare(b.id)).map(({ id }) => id),
    ])
  );
}

export interface CanonicalResolutionResult {
  readonly resolved: NormalizedKeyword[];
  readonly remappedCount: number;
}

/**
 * 오늘 키워드가 지난 회차와 같은 소식이면 그때의 이름표를 이어받는다. 띄어쓰기나 한글/영문
 * 표기만 달라졌을 때 저장한 소식, 조회수, 순위 변화가 끊기지 않게 하기 위해서다.
 * 같은 소식이라고 확신할 수 없으면(버전·등급·제품 단어가 다름 포함) 새 이름표를 쓴다.
 */
export function resolveCanonicalKeywordIds(
  keywords: readonly NormalizedKeyword[],
  idsByTopic: ReadonlyMap<string, readonly string[]>
): CanonicalResolutionResult {
  const ownKeywordIds = new Set(keywords.map((keyword) => keyword.keywordId));
  const usedIds = new Set<string>();
  let remappedCount = 0;

  const resolved = keywords.map((keyword) => {
    const candidates = idsByTopic.get(parseTopicIdentity(keyword.keyword).key) ?? [];
    const keywordId =
      candidates.find(
        (id) => !usedIds.has(id) && (id === keyword.keywordId || !ownKeywordIds.has(id))
      ) ?? keyword.keywordId;
    usedIds.add(keywordId);
    if (keywordId === keyword.keywordId) return keyword;
    remappedCount += 1;
    return { ...keyword, keywordId };
  });

  return { resolved, remappedCount };
}
