import assert from "node:assert/strict";
import test from "node:test";
import { englishPromoInput, hasEnglishPromo, publicPromos } from "./promo-language";
import type { PromoContent } from "./db/queries";

const original: PromoContent = {
  id: 1, slug: "ko", tag: "INFO", tag_color: "#ff00ff", link_url: "",
  title_ko: "소식", subtitle_ko: "안내", body_ko: "본문",
  title_en: "소식", subtitle_en: "안내", body_en: "본문",
  image_url: "", gradient_from: "#ff00ff", gradient_to: "#aaaaaa", icon_name: "news",
  sort_order: 0, enabled: true, created_at: "2026-12-01", updated_at: "2026-12-02",
};
const localized = {...original, id: 2, slug: "en", title_en: "News", subtitle_en: "New today", body_en: "Watch the update."};

test("never publish the old Korean mirror as English", () => {
  assert.deepEqual(publicPromos([original], "en"), []);
  assert.equal(publicPromos([original], "ko")[0].body, original.body_ko);
  const items = publicPromos([original, localized], "en");
  assert.deepEqual(items.map(x => x.slug), ["en"]);
  assert.equal(items[0].body, localized.body_en);
  assert.ok(!("body_ko" in items[0]));
  assert.ok(!("enabled" in items[0]));
});

test("missing fields and partially translated ads stay out of both English surfaces", () => {
  for (const change of [{tag:"알림"}, {body_en:"오늘"}, {title_en:"소식"}, {subtitle_en:"가"}, {title_en:" "}, {body_en:""}]) {
    assert.equal(hasEnglishPromo({...localized,...change}), false);
  }
  assert.equal(hasEnglishPromo({...localized, subtitle_en:""}),true);
  assert.equal(hasEnglishPromo({...localized, body_en:"",body_ko:"",link_url:"https://example.org"} as PromoContent),true);
});

test("Korean-only creation stores blank translation fields and rejects half-written English entries", () => {
  assert.deepEqual(englishPromoInput({titleKo: "한국어"}, "본문"), {titleEn:"",subtitleEn:"",bodyEn:""});
  for (const body of [{titleEn:"News"},{bodyEn:"Story."},{titleEn:"News", bodyEn:"한국어"}, {subtitleEn:"stub"}]) {
    assert.equal(englishPromoInput(body,"본문"),null);
  }
  assert.deepEqual(englishPromoInput({titleEn:" Hello ", bodyEn:" Story. ",subtitleEn:"Intro"}, "본문"),
    {titleEn:"Hello", subtitleEn:"Intro", bodyEn:"Story."});
});
