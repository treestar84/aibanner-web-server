import type { RssItem } from "./rss";
import { collectParts, type SourceReport, type SourceSample } from "./source_report";

// 벤더 공식 포럼(Discourse) 공지 카테고리 — 도구 기능 발표 전용 채널.
// "Bugbot is now 3x faster", "Cursor Python SDK" 같은 기능 발표는
// 뉴스 RSS·모델 카탈로그 어디에도 잡히지 않는 사각지대 신호다.
// Discourse는 카테고리 JSON을 무인증으로 제공한다.

export interface VendorForumConfig {
  vendor: string; // 제목 prefix ("Cursor")
  baseUrl: string; // "https://forum.cursor.com"
  categoryPath: string; // "/c/announcements/11.json"
  domain: string; // "forum.cursor.com"
}

export const VENDOR_FORUMS: VendorForumConfig[] = [
  {
    vendor: "Cursor",
    baseUrl: "https://forum.cursor.com",
    categoryPath: "/c/announcements/11.json",
    domain: "forum.cursor.com",
  },
  {
    vendor: "OpenAI",
    baseUrl: "https://community.openai.com",
    categoryPath: "/c/announcements/6.json",
    domain: "community.openai.com",
  },
];

export interface DiscourseTopic {
  id: number;
  title?: string | null;
  slug?: string | null;
  created_at?: string | null;
  like_count?: number | null;
  posts_count?: number | null;
}

export function mapDiscourseTopics(
  topics: readonly DiscourseTopic[],
  config: VendorForumConfig,
  cutoff: Date
): RssItem[] {
  const items: RssItem[] = [];

  for (const topic of topics) {
    if (!topic || typeof topic.title !== "string") continue;
    const title = topic.title.trim();
    if (!topic.id || !title || !topic.created_at) continue;

    // 공지 카테고리에는 고정(pinned) 옛 글이 섞이므로 작성 시각으로 필터
    const publishedAt = new Date(topic.created_at);
    if (!(publishedAt > cutoff) || publishedAt.getTime() > Date.now()) continue;

    // 제목에 벤더명이 이미 있으면 prefix 생략 (키워드 추출 맥락 확보용)
    const needsPrefix = !title.toLowerCase().includes(config.vendor.toLowerCase());
    const fullTitle = needsPrefix ? `${config.vendor}: ${title}` : title;

    items.push({
      title: fullTitle,
      link: `${config.baseUrl}/t/${topic.slug ?? "topic"}/${topic.id}`,
      publishedAt,
      summary: "",
      sourceDomain: config.domain,
      feedTitle: `${config.vendor} Announcements`,
      tier: "P0_CURATED",
      lang: "en",
      engagement: {
        score: topic.like_count ?? 0,
        comments: Math.max(0, (topic.posts_count ?? 1) - 1),
      },
    });
  }

  return items;
}

async function fetchVendorForum(
  config: VendorForumConfig,
  cutoff: Date,
  sample: SourceSample,
): Promise<RssItem[]> {
  const res = await fetch(`${config.baseUrl}${config.categoryPath}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000), redirect: "error",
  });
  sample.http = res.status;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const topics = data?.topic_list?.topics;
  if (!Array.isArray(topics)) {
    sample.emptyDocument = !data;
    throw new Error("Invalid forum document");
  }
  sample.raw = topics.length;
  sample.dated = topics.filter(t => Date.parse(t?.created_at) > +cutoff && Date.parse(t.created_at) <= Date.now()).length;
  return mapDiscourseTopics(topics, config, cutoff);
}

export async function collectVendorAnnouncementItems(windowHours = 72): Promise<SourceReport> {
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  return collectParts(
    VENDOR_FORUMS.map((config) => ({
      name: config.vendor, healthKey: "forum:" + config.vendor,
      collect: (sample) => fetchVendorForum(config, cutoff, sample),
    }))
  );
}
