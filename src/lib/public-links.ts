import type { Metadata } from "next";

const live = "https://aibanner-web-server.vercel.app";
const website = "https://vibenow-app.vercel.app";
const store = "https://play.google.com/store/apps/details?id=com.aitrendwidget.ai_trend_news";

export const playStoreLink = (english: boolean) => english ? store + "&hl=en" : store;
export const siteLink = (english: boolean, path: "news" | "contact" | "privacy") =>
  `${website}/${english ? "en" : "ko"}/${path}`;

export function liveMetadata(english: boolean): Metadata {
  const languages = { ko: live + "/app", en: live + "/en/app", "x-default": live + "/app" };
  const url = english ? languages.en : languages.ko;
  const title = english ? "Live AI trends | VibeNow" : "AI 트렌드 위젯";
  const description = english
    ? "Explore AI news summaries, keyword rankings and original sources."
    : "실시간 AI 키워드 랭킹 — 지금 가장 주목받는 AI 트렌드";
  const image = website + "/opengraph-image?lang=" + (english ? "en" : "ko");
  return {
    title, description,
    alternates: { canonical: url, languages },
    openGraph: {
      url, title, description, type: "website", siteName: "VibeNow",
      locale: english ? "en_US" : "ko_KR",
      alternateLocale: [english ? "ko_KR" : "en_US"],
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
