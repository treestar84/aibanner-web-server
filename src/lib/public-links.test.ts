import assert from "node:assert/strict";
import test from "node:test";
import { liveMetadata, playStoreLink, siteLink } from "./public-links";

test("live pages have reciprocal canonical language links and localized previews", () => {
  const ko = liveMetadata(false), en = liveMetadata(true);
  assert.deepEqual(ko.alternates?.languages, en.alternates?.languages);
  assert.equal(ko.alternates?.canonical, "https://aibanner-web-server.vercel.app/app");
  assert.equal(en.alternates?.canonical, "https://aibanner-web-server.vercel.app/en/app");
  for (const [value, lang] of [[en, "en"], [ko, "ko"]] as const) {
    assert.equal(value.openGraph?.url, value.alternates?.canonical);
    assert.ok(JSON.stringify(value.openGraph?.images).includes("/opengraph-image?lang=" + lang));
  }
});

test("English store links request the language without forcing the country or copying receipt parameters", () => {
  assert.equal(playStoreLink(false), "https://play.google.com/store/apps/details?id=com.aitrendwidget.ai_trend_news");
  assert.equal(playStoreLink(true), playStoreLink(false) + "&hl=en");
  assert.equal(siteLink(false, "privacy"), "https://vibenow-app.vercel.app/ko/privacy");
  assert.equal(siteLink(true, "contact"), "https://vibenow-app.vercel.app/en/contact");
});
