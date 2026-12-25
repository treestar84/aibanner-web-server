const HANGUL_RE = /[\uAC00-\uD7AF\u3130-\u318F\u1100-\u11FF]/;

export function normalizeKeywordSurface(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    // qwen3.5 -> qwen 3.5 (버전 표기 토큰 분리)
    .replace(/([a-z])(\d+(?:\.\d+)?)(?=\b)/gi, "$1 $2")
    .replace(/[_\-·/]+/g, " ")
    .replace(/[“”"'`~!@#$%^&*()+=[\]{}|\\:;<>?,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 이름에서 바로 나오는 이름표(keyword_id). 같은 표기면 언제나 같은 값이다. */
export function buildKeywordId(text: string): string {
  const normalized = normalizeKeywordSurface(text);
  const hasKorean = HANGUL_RE.test(normalized);

  if (!hasKorean) {
    const ascii = normalized
      .replace(/[^a-z0-9.\s]/g, " ")
      .replace(/\./g, "_")
      .replace(/\s+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (ascii.replace(/_/g, "").length >= 2) return ascii;
  }

  // 한국어 포함 텍스트 또는 너무 짧은 ASCII → 충돌 방지 해시
  let hash = 0;
  const source = normalized || text;
  for (let i = 0; i < source.length; i++) {
    hash = ((hash << 5) - hash + source.charCodeAt(i)) >>> 0;
  }
  return `kw_${hash.toString(36)}`;
}
