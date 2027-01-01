import type { Keyword } from "./db/queries";

const hangul = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/;

export function editionSummary(row: Pick<Keyword, "summary_short" | "summary_short_en">, english: boolean) {
  if (!english) return row.summary_short;
  const text = row.summary_short_en?.trim();
  // A lightweight ranking entry may deliberately have no detail in either language.
  if (!text && !row.summary_short?.trim()) return "";
  if (!text || (hangul.test(text) && (text === row.summary_short?.trim() || !/[a-z]/i.test(text)))) {
    return "English summary unavailable.";
  }
  return text;
}

export function editionTags(row: Pick<Keyword, "bullets_ko" | "bullets_en">, english: boolean): string[] {
  const raw = english ? row.bullets_en : row.bullets_ko;
  if (!raw) return [];
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values)) return [];
    return values.filter((v): v is string => typeof v === "string" && (!english || !hangul.test(v)));
  } catch {
    return [];
  }
}
