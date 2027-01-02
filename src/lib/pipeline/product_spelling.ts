import type { Keyword, Source } from "../db/queries";

// Editorial decisions only. Similar spellings can be different products.
// The Msty site and the original repository both spell it without an i.
const reviewed = new Map([
  ["Misty Studio Desktop", { label: "Msty Studio Desktop", supported: /\bMsty Studio Desktop\b/ }],
]);

type Story = {
  keyword: Pick<Keyword, "rank" | "keyword" | "keyword_ko" | "keyword_en" |
    "top_source_title" | "summary_short" | "summary_short_en">;
  sources: readonly Pick<Source, "title" | "snippet">[];
};

/** Run only on newly prepared rows. Keep IDs, aliases, ranks and source text intact. */
export function withReviewedSpellings<T extends Story>(entries: readonly T[], protectedRanks: ReadonlySet<number>): T[] {
  const reserved = new Set(entries.flatMap(({ keyword: k }) =>
    [k.keyword, k.keyword_en, k.keyword_ko].map(name => name.toLowerCase())));
  return entries.map(entry => {
    const k = entry.keyword;
    const correction = reviewed.get(k.keyword);
    if (!correction || protectedRanks.has(k.rank) || reserved.has(correction.label.toLowerCase()) ||
        k.keyword_ko !== k.keyword || k.keyword_en !== k.keyword) return entry;

    const parts = [k.top_source_title, k.summary_short, k.summary_short_en];
    const { label, supported } = correction;
    if (!parts.every(text => text && supported.test(text))) return entry;
    const conflicts = (text: string | null) => text?.toLowerCase().includes(k.keyword.toLowerCase());
    if (parts.some(conflicts) || entry.sources.some(s => conflicts(s.title) || conflicts(s.snippet))) return entry;

    reserved.add(label.toLowerCase());
    return { ...entry, keyword: { ...k, keyword_ko: label, keyword_en: label } };
  });
}
