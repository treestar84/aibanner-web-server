import type { PromoContent } from "./db/queries";

const hangul = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/;

type Copy = Pick<PromoContent, "tag" | "title_en" | "subtitle_en" | "body_en" | "body_ko">;

// Older admin clients copied Korean text to the English columns. Never use
// these rows as English copy, including inside a precomputed content bundle.
export function hasEnglishPromo(row: Copy): boolean {
  if (!row.title_en?.trim() || (row.body_ko?.trim() && !row.body_en?.trim())) return false;
  const copy = [row.title_en, row.subtitle_en, row.body_en].join(" ");
  return /[A-Za-z]/.test(copy) && !hangul.test(copy) && !hangul.test(row.tag);
}

export function englishPromoInput(input: Record<string, unknown>, bodyKo: string) {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const titleEn = text(input.titleEn);
  const bodyEn = text(input.bodyEn);
  const subtitleEn = text(input.subtitleEn);
  if ((titleEn || bodyEn || subtitleEn) && !hasEnglishPromo({
    tag: text(input.tag), title_en: titleEn, body_en: bodyEn, subtitle_en: subtitleEn, body_ko: bodyKo,
  })) return null;
  return {titleEn, subtitleEn, bodyEn};
}

export function publicPromos(rows: PromoContent[], lang: "en" | "ko") {
  return rows.filter(row => lang === "ko" || hasEnglishPromo(row)).map(r => ({
    id: r.id,
    slug: r.slug,
    tag: r.tag,
    tagColor: r.tag_color,
    title: lang === "en" ? r.title_en : r.title_ko,
    subtitle: lang === "en" ? r.subtitle_en : r.subtitle_ko,
    body: lang === "en" ? r.body_en : r.body_ko,
    imageUrl: r.image_url,
    gradientFrom: r.gradient_from,
    gradientTo: r.gradient_to,
    iconName: r.icon_name,
    linkUrl: r.link_url,
  }));
}
