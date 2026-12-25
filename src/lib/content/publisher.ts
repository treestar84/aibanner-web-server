import { contentBundlesEnabled } from "@/lib/deferred-rollout";
import { readLimitedBody, safeFetchBytes } from "../safe-fetch";
import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { get, put } from "@vercel/blob";
import { sql } from "@/lib/db/client";
import {
  getActiveManualKeywordIds,
  getHotKeywords,
  getLatestSnapshotWithKeywords,
  getTopKeywords,
  getRecentYoutubeVideos,
  listManualYoutubeLinks,
  listPromoContents,
  getPromoMaxUpdatedAt,
  getKeywordSparklines,
  type Keyword,
  type Source,
  normalizeStoredSourceDate,
} from "@/lib/db/queries";
import { splitTrendGroups } from "@/lib/api/trend_groups";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import { isOfficialSource } from "@/lib/pipeline/official_sites";
import {
  normalizePrimaryType,
  classifySourceCategory,
} from "@/lib/pipeline/source_category";
import { buildSnsDeeplinks } from "@/lib/pipeline/sns_deeplinks";
import {
  selectTopTrendDisplayKeywords,
  isTop20LightweightGuardEnabled,
} from "@/lib/api/top_trends_display_quality";
import { buildFreshness } from "@/lib/api/freshness";
import {
  hashBytes,
  stableJson,
  makeSection,
  packCore,
  validatePackedCore,
  type ContentCore,
  type ContentManifest,
  type ContentSection,
} from "./contract";
import { readCommunitySection, readOlderCommunity } from "./community";
import { buildMediaPack } from "./media";
import { publishVerifiedCore } from "./publication";
import { readRecentPodcasts } from "./podcast";
import { selectVideoPool } from "./video_pool";

function trendItem(kw: Keyword, lang: "ko" | "en") {
  const keyword =
    lang === "en" ? kw.keyword_en || kw.keyword : kw.keyword_ko || kw.keyword;
  const title =
    lang === "en"
      ? kw.top_source_title_en || kw.top_source_title
      : kw.top_source_title_ko || kw.top_source_title;
  return {
    id: kw.keyword_id,
    keyword,
    rank: kw.rank,
    deltaRank: kw.delta_rank,
    isNew: kw.is_new,
    score: kw.score,
    scoreBreakdown: {
      recency: kw.score_recency,
      frequency: kw.score_frequency,
      authority: kw.score_authority,
      velocity: kw.score_velocity,
      engagement: kw.score_engagement,
      internal: kw.score_internal,
    },
    summaryShort:
      lang === "en"
        ? kw.summary_short_en || kw.summary_short
        : kw.summary_short,
    primaryType: normalizePrimaryType(kw.primary_type, {
      type: kw.primary_type,
      domain: kw.top_source_domain,
      url: kw.top_source_url,
      title,
    }),
    topSource: kw.top_source_url
      ? {
          title,
          url: kw.top_source_url,
          source: kw.top_source_domain,
          snippet: null,
          imageUrl: kw.top_source_image_url,
        }
      : null,
    deeplinks: buildSnsDeeplinks(keyword),
  };
}
function detail(
  kw: Keyword,
  sources: Source[],
  lang: "ko" | "en",
  sparkline: number[] = [],
) {
  const item = trendItem(kw, lang);
  const groups = new Map<string, unknown[]>();
  for (const s of sources
    .filter(
      (s) => s.snapshot_id === kw.snapshot_id && s.keyword_id === kw.keyword_id,
    )
    .sort(
      (a, b) =>
        (Date.parse(b.published_at_utc || "") || 0) -
        (Date.parse(a.published_at_utc || "") || 0),
    )) {
    const type = classifySourceCategory(s);
    const group = groups.get(type) ?? [];
    group.push({
      title: lang === "en" ? s.title_en || s.title : s.title_ko || s.title,
      url: s.url,
      source: s.domain,
      publishedAt: s.published_at_utc,
      snippet: s.snippet ?? "",
      imageUrl: s.image_url,
      isOfficial: isOfficialSource(s.url, kw),
    });
    groups.set(type, group);
  }
  let bullets: unknown = [];
  try {
    bullets = JSON.parse(
      lang === "en"
        ? kw.bullets_en || kw.bullets_ko || "[]"
        : kw.bullets_ko || "[]",
    );
  } catch {
    /* malformed optional bullets */
  }
  return {
    snapshotId: kw.snapshot_id,
    id: kw.keyword_id,
    keyword: item.keyword,
    updatedAt: kw.created_at,
    summary: item.summaryShort,
    bullets,
    sources: Array.from(groups, ([type, items]) => ({ type, items })),
    deeplinks: item.deeplinks,
    rank: kw.group_key ? 0 : kw.rank,
    deltaRank: kw.delta_rank,
    sparkline,
    notice:
      lang === "en"
        ? "Summaries and title translations are AI-generated."
        : "요약과 제목 번역은 AI가 생성했습니다.",
  };
}
async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const result = await safeFetchBytes(url, { timeoutMs: 10000, maxBytes: 2 * 1024 * 1024 });
  return JSON.parse(result.bytes.toString("utf8"));
}
async function previous(
  lang: "ko" | "en",
): Promise<{ core?: ContentCore; manifest?: ContentManifest; etag?: string }> {
  const result = await get(`app-content/v1/${lang}/latest.json`, {
    access: "public",
    abortSignal: AbortSignal.timeout(10_000),
  });
  if (!result) return {};
  if (result.statusCode !== 200 || !result.blob.etag) throw new Error("Manifest metadata unavailable");

  // Use the ETag paired with these bytes. A separate metadata read can race with a cached manifest.
  const manifestBytes = await readLimitedBody({ headers: result.headers, body: result.stream }, 256 * 1024);
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as ContentManifest;
  if (manifest.schema !== 1 || manifest.lang !== lang || !Number.isFinite(Date.parse(manifest.publishedAt))) {
    throw new Error("Invalid manifest");
  }
  const coreUrl = new URL(manifest.core.path, result.blob.url);
  if (coreUrl.origin !== new URL(result.blob.url).origin) throw new Error("Unexpected core origin");
  const packed = await safeFetchBytes(coreUrl.href, { timeoutMs: 10_000, maxBytes: 1024 * 1024 });
  const core = validatePackedCore(packed.bytes, manifest.core.sha256);
  if (core.lang !== lang) throw new Error("Invalid core language");
  return { core, manifest, etag: result.blob.etag };
}

/** 요청 시 조립하지 않는다. 완료된 크론 발행에서만 실행된다. */
export async function publishContentBundles() {
  if (!contentBundlesEnabled()) return { enabled: false };
  const owner = randomUUID();
  const acquired =
    await sql`INSERT INTO content_publish_leases(name,owner,expires_at) VALUES('content-v1',${owner},NOW()+INTERVAL '4 minutes')
    ON CONFLICT(name) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at WHERE content_publish_leases.expires_at<NOW() RETURNING name`;
  if (!acquired.length) return { enabled: true, skipped: "lease" };
  try {
    const snapshot = await getLatestSnapshotWithKeywords("realtime");
    if (!snapshot) throw new Error("No completed snapshot");
    const [
      topRows,
      hotRows,
      manualIds,
      community,
      videos,
      longVideos,
      shortVideos,
      manualVideos,
      promos,
      promoUpdated,
    ] = await Promise.all([
      getTopKeywords(snapshot.snapshot_id, 100),
      getHotKeywords(3, 200, 10, "realtime"),
      getActiveManualKeywordIds("realtime"),
      readCommunitySection(),
      getRecentYoutubeVideos(50, "all"),
      getRecentYoutubeVideos(20, "longform"),
      getRecentYoutubeVideos(20, "shorts"),
      listManualYoutubeLinks(),
      listPromoContents(true),
      getPromoMaxUpdatedAt(),
    ]);
    const { ranked, groups } = splitTrendGroups(
      filterActiveSnapshotKeywords(topRows, manualIds),
      10,
    );
    const top = selectTopTrendDisplayKeywords(
      ranked,
      10,
      isTop20LightweightGuardEnabled(),
    );
    if (!top.length) throw new Error("Empty completed trends");
    const burning = filterActiveSnapshotKeywords(hotRows, manualIds).slice(
      0,
      50,
    );
    // 묶음을 펼쳤을 때도 바로 읽도록 상세를 함께 싣는다. 앱이 받는 상한은 20개다.
    const shown = [...top, ...groups.flatMap((group) => group.items)].slice(0, 20);
    const seen = new Set(shown.map((k) => k.keyword_id));
    const detailed = [
      ...shown,
      ...burning
        .filter((k) => !seen.has(k.keyword_id))
        .slice(0, Math.min(10, 20 - shown.length)),
    ];
    // 상세 소스도 한 번에 가져온다. self-HTTP/detail별 DB waterfall 없음.
    const snapshotIds = [...new Set(detailed.map((k) => k.snapshot_id))];
    const sourceRows =
      (await sql`SELECT * FROM sources WHERE snapshot_id=ANY(${snapshotIds}::text[]) AND keyword_id=ANY(${detailed.map((k) => k.keyword_id)}::text[])`) as Source[];
    const sources = sourceRows.map(normalizeStoredSourceDate);
    const sparklines = await getKeywordSparklines(
      detailed.map((k) => k.keyword_id),
    );
    const manual = manualVideos.map((v) => ({
      ...v,
      view_count: null,
      like_count: null,
      duration_seconds: null,
      is_manual: true,
    }));
    type VideoPoolRow =
      | (typeof manual)[number]
      | ((typeof videos)[number] & { is_manual: boolean });
    const videoItems = selectVideoPool<VideoPoolRow>({
      manual,
      all: videos.map((v) => ({ ...v, is_manual: false })),
      longform: longVideos.map((v) => ({ ...v, is_manual: false })),
      shorts: shortVideos.map((v) => ({ ...v, is_manual: false })),
    }).map((v) => ({
      videoId: v.video_id,
      channelName: v.channel_name,
      title: v.title,
      thumbnailUrl: v.thumbnail_url,
      videoUrl: v.video_url,
      publishedAt: v.published_at,
      viewCount: v.view_count,
      likeCount: v.like_count,
      durationSeconds: v.duration_seconds,
      videoType: v.video_type,
      isManual: v.is_manual,
    }));
    const youtubePublishedAt = new Date(
      Math.max(
        ...[
          snapshot.updated_at_utc,
          ...manualVideos.map((v) => v.updated_at),
          ...videoItems.map((v) => v.publishedAt),
        ]
          .map((value) => Date.parse(value))
          .filter(Number.isFinite),
      ),
    ).toISOString();
    const aux = await Promise.allSettled([
      fetchJson("https://ainews-amber.vercel.app/api/hot-topics.json"),
      fetchJson("https://ainews-amber.vercel.app/podcasts/latest.json"),
    ]);
    const recentPodcasts =
      aux[1].status === "fulfilled"
        ? await readRecentPodcasts(aux[1].value, fetchJson)
        : [];
    const indexes = community.data.indexes as Record<string, number[]>;
    const older = await readOlderCommunity(indexes.latest.at(-1) ?? null);
    const archiveBytes = gzipSync(stableJson({ schema: 1, ...older }), {
      level: 9,
    });
    const archiveHash = hashBytes(archiveBytes);
    const published: Record<string, string> = {};
    for (const lang of ["ko", "en"] as const) {
      const old = await previous(lang);
      const base = {
        mode: snapshot.pipeline_mode,
        freshness: buildFreshness(snapshot.updated_at_utc, snapshot.next_update_at_utc),
        snapshotId: snapshot.snapshot_id,
        updatedAt: snapshot.updated_at_utc,
      };
      const sections: Record<string, ContentSection> = {
        trends: makeSection(
          {
            ...base,
            nextUpdateAt: snapshot.next_update_at_utc,
            items: top.map((k) => trendItem(k, lang)),
            groups: groups.map(({ groupKey, items }) => ({
              groupKey,
              items: items.map((k) => trendItem(k, lang)),
            })),
          },
          snapshot.updated_at_utc,
        ),
        burning: makeSection(
          {
            ...base,
            lifecycleDays: 3,
            topRankLimit: 10,
            items: burning.map((k) => ({
              ...trendItem(k, lang),
              viewCount: k.view_count,
              lastViewedAt: k.last_viewed_at,
            })),
          },
          snapshot.updated_at_utc,
        ),
        details: makeSection(
          Object.fromEntries(
            detailed.map((k) => [
              k.keyword_id,
              detail(k, sources, lang, sparklines.get(k.keyword_id) ?? []),
            ]),
          ),
          snapshot.updated_at_utc,
        ),
        community,
        youtube: makeSection(
          {
            updatedAt: youtubePublishedAt,
            nextUpdateAt: snapshot.next_update_at_utc,
            type: "all",
            items: videoItems,
          },
          youtubePublishedAt,
        ),
        promos: makeSection(
          {
            updatedAt: promoUpdated,
            items: promos.map((r) => ({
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
            })),
          },
          promoUpdated || snapshot.updated_at_utc,
        ),
      };
      for (const [index, name] of ["hotTopics", "podcast"].entries()) {
        const source = aux[index];
        try {
          if (source.status !== "fulfilled")
            throw new Error("Auxiliary source unavailable");
          const data = source.value;
          if (name === "hotTopics") {
            if (
              data.version !== 1 ||
              !Array.isArray(data.topics) ||
              !data.topics.length
            )
              throw new Error("Invalid hot topic source");
            const topics = data.topics.slice(0, 20);
            sections[name] = makeSection(
              { ...data, topics, count: topics.length },
              String(data.generated_at),
            );
          } else {
            if (
              data.status !== "ready" ||
              Number(data.source_count) < 7 ||
              typeof data.audio_url !== "string" ||
              !data.audio_url.startsWith("https://") ||
              Number(data.duration_seconds) <= 0
            )
              throw new Error("Unplayable podcast source");
            sections[name] = makeSection(
              {
                latest: data,
                recent: recentPodcasts.length ? recentPodcasts : [data],
              },
              String(data.generated_at),
            );
          }
        } catch {
          if (old.core?.sections[name])
            sections[name] = { ...old.core.sections[name], status: "carried" };
        }
      }
      const core: ContentCore = { schema: 1, lang, sections };
      const packed = packCore(core);
      if (packed.bytes.length > 250 * 1024)
        console.warn("[content/core-size]", {
          lang,
          encodedBytes: packed.bytes.length,
        });
      validatePackedCore(packed.bytes, packed.sha256);
      const pathname = `app-content/v1/${lang}/core/${packed.sha256}.json.gz`;
      const manifest: ContentManifest = {
        schema: 1,
        lang,
        publishGeneration: packed.sha256,
        publishedAt: snapshot.updated_at_utc,
        nextExpectedAt: snapshot.next_update_at_utc,
        scheduleUtc: (
          process.env.PIPELINE_REALTIME_SCHEDULE_UTC ??
          "00:10,02:10,04:10,06:10"
        )
          .split(",")
          .map((s) => s.trim()),
        core: {
          path: `core/${packed.sha256}.json.gz`,
          sha256: packed.sha256,
          bytes: packed.bytes.length,
          encoding: "gzip",
        },
        sections: Object.fromEntries(
          Object.entries(sections).map(
            ([name, { data: _data, ...metadata }]) => [name, metadata],
          ),
        ),
      };
      const archivePath = `archive/${archiveHash}.json.gz`;
      await put(`app-content/v1/${lang}/${archivePath}`, archiveBytes, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/gzip",
        cacheControlMaxAge: 31536000,
      });
      manifest.olderCommunity = {
        path: archivePath,
        sha256: archiveHash,
        bytes: archiveBytes.length,
        encoding: "gzip",
      };
      if (
        old.manifest &&
        Date.parse(old.manifest.publishedAt) > Date.parse(manifest.publishedAt)
      )
        throw new Error("Refusing older publication");
      const pointerUrl = await publishVerifiedCore({
        bytes: packed.bytes,
        manifest,
        upload: async () =>
          (
            await put(pathname, packed.bytes, {
              access: "public",
              addRandomSuffix: false,
              allowOverwrite: true,
              contentType: "application/gzip",
              cacheControlMaxAge: 31536000,
            })
          ).url,
        readPublic: async (url) => {
          return (await safeFetchBytes(url, { timeoutMs: 10000, maxBytes: 1024 * 1024 })).bytes;
        },
        verifyLease: async () => {
          const lease =
            await sql`SELECT name FROM content_publish_leases WHERE name='content-v1' AND owner=${owner} AND expires_at>NOW()`;
          return lease.length === 1;
        },
        advance: async () =>
          (
            await put(
              `app-content/v1/${lang}/latest.json`,
              JSON.stringify(manifest),
              {
                access: "public",
                addRandomSuffix: false,
                allowOverwrite: !!old.etag,
                ifMatch: old.etag,
                contentType: "application/json",
                cacheControlMaxAge: 60,
              },
            )
          ).url,
      });
      published[lang] = pointerUrl;
      console.log("[content/publish]", {
        lang,
        encodedBytes: packed.bytes.length,
        decodedBytes: gunzipSync(packed.bytes).length,
        generation: packed.sha256,
      });
    }
    return { enabled: true, published };
  } finally {
    await sql`DELETE FROM content_publish_leases WHERE name='content-v1' AND owner=${owner}`;
  }
}

/** 별도 크론 함수에서 미디어를 발행한다. snapshot 함수의 실행시간을 공유하지 않는다. */
export async function publishContentMedia() {
  if (!contentBundlesEnabled()) return { enabled: false };
  const ko = await previous("ko");
  if (!ko.core || !ko.manifest) return { enabled: true, skipped: "no-core" };
  const packs = await Promise.all([
    buildMediaPack(ko.core, false),
    buildMediaPack(ko.core, true),
  ]);
  const updated: string[] = [];
  for (const lang of ["ko", "en"] as const) {
    const state = lang === "ko" ? ko : await previous(lang);
    if (!state.manifest || !state.etag ||
        state.manifest.publishedAt !== ko.manifest.publishedAt) continue;
    const media: NonNullable<ContentManifest["media"]> = {};
    for (const [index, name] of ["mobileLite", "wifiRich"].entries()) {
      const pack = packs[index];
      if (!pack) continue;
      const path = `media/${pack.sha256}.zip`;
      await put(`app-content/v1/${lang}/${path}`, pack.bytes, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/zip",
        cacheControlMaxAge: 31536000,
      });
      media[name] = {
        path,
        sha256: pack.sha256,
        bytes: pack.bytes.length,
        encoding: "zip",
      };
    }
    if (Object.keys(media).length) {
      await put(
        `app-content/v1/${lang}/latest.json`,
        JSON.stringify({ ...state.manifest, media }),
        {
          access: "public",
          addRandomSuffix: false,
          allowOverwrite: true,
          ifMatch: state.etag,
          contentType: "application/json",
          cacheControlMaxAge: 60,
        },
      );
      updated.push(lang);
    }
  }
  return { enabled: true, updated };
}
