import { isAllowedEvidence } from "./keyword_boost_policy";
import type { ReviewEntry } from "./lead_review";

const aliases = new Map([
  ["$", "usd"], ["달러", "usd"], ["원", "krw"], ["₩", "krw"], ["€", "eur"], ["£", "gbp"],
  ["배", "x"], ["×", "x"], ["퍼센트", "%"], ["percent", "%"],
]);

/** Keep the value and unit together. Do not translate currencies or expand
 * implied units. Version numbers and dates without a measured unit do not match. */
export function quantities(text: string) {
  const normalized = text.normalize("NFKC").replace(/(\d),(?=\d{3}(?:\D|$))/g, "$1");
  const matches = normalized.matchAll(
    /(?:^|[^a-z0-9.,])(?:(usd|krw|eur|gbp|[$₩€£])\s*([+-]?\d+(?:\.\d+)?)(?:\s*(thousand|million|billion|trillion|[kmb])(?![a-z]))?|([+-]?\d+(?:\.\d+)?)\s*(%|퍼센트|percent|(?:천|만|억)?\s*(?:달러|원)|배|×|x|usd|krw|gbp|eur|[kmgt]i?b)(?![a-z0-9]))/gi,
  );
  const result = new Set<string>();
  for (const [, prefix, amount, scale, value, suffix] of matches) {
    // Preserve the case of storage units (e.g. Gb vs GB) and explicit price scale.
    const raw = (prefix ?? suffix).replace(/\s+/g, "");
    const unit = /^[kmgt]i?b$/i.test(raw) ? raw : raw.toLowerCase();
    result.add((amount ?? value) + ":" + (aliases.get(unit) ?? unit) + ":" + (scale ?? "").toLowerCase());
  }
  return result;
}

/** A matching string does not validate the metric, its denominator, or study
 * conditions. Missing text means "check manually", never "false". */
export function reviewNumbers(entries: readonly ReviewEntry[]) {
  const stats = { checked: 0, quantified: 0, languageDifferences: [] as number[],
    missingFromLead: [] as number[], missingFromAll: [] as number[] };
  for (const { keyword: k, sources } of entries) {
    if (!k.summary_short.trim() || !k.summary_short_en.trim()) continue;
    stats.checked++;
    const ko = quantities(k.summary_short);
    const en = quantities(k.summary_short_en);
    const claims = new Set([...ko, ...en]);
    if (!claims.size) continue;
    stats.quantified++;
    if (ko.size !== en.size || [...ko].some(value => !en.has(value))) stats.languageDifferences.push(k.rank);
    const lead = new Set<string>(), all = new Set<string>();
    for (const source of sources) {
      if (!isAllowedEvidence(source)) continue;
      for (const value of quantities(source.title + " " + (source.snippet ?? ""))) {
        all.add(value);
        if (source.url === k.top_source_url) lead.add(value);
      }
    }
    if ([...claims].some(value => !lead.has(value))) stats.missingFromLead.push(k.rank);
    if ([...claims].some(value => !all.has(value))) stats.missingFromAll.push(k.rank);
  }
  return stats;
}
