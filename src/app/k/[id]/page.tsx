import { cache } from "react";
import { isManualKeywordId } from "@/lib/manual-keywords";
import { notFound } from "next/navigation";
import {
  getActiveManualKeywordIds,
  getPublicKeywordForPage,
  getSourcesByKeyword,
} from "@/lib/db/queries";
import type { Source } from "@/lib/db/queries";
import Link from "next/link";
import { AppCallout, EditorialShell } from "@/app/_components/editorial-shell";
import styles from "@/app/_components/editorial.module.css";
import Image from "next/image";
import type { Metadata } from "next";
import { classifySourceCategory } from "@/lib/pipeline/source_category";

export const revalidate = 900; // ISR: 15분

// ─── Metadata ─────────────────────────────────────────────────────────────────

type DetailQuery = { lang?: string | string[]; from?: string | string[]; snapshotId?: string | string[] };
const first = (value?: string | string[]) => Array.isArray(value) ? value[0] : value;

function localized(keyword: NonNullable<Awaited<ReturnType<typeof getPublicKeywordForPage>>>, english: boolean) {
  return {
    displayKeyword: (english ? keyword.keyword_en : keyword.keyword_ko) || keyword.keyword,
    summary: (english && keyword.summary_short_en) || keyword.summary_short,
  };
}

// 제목·공유 미리보기와 본문이 같은 회차와 공개 상태를 보도록 한다.
const getVisibleKeyword = cache(async (id: string, snapshotId?: string) => {
  if (snapshotId !== undefined && (!snapshotId.trim() || snapshotId.length > 100)) return null;
  if (isManualKeywordId(id) && !(await getActiveManualKeywordIds("realtime")).has(id)) {
    return null;
  }
  return getPublicKeywordForPage(id, snapshotId ?? null);
});

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<DetailQuery>;
}): Promise<Metadata> {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const keyword = await getVisibleKeyword(id, first(query?.snapshotId));
  const english = first(query?.lang) === "en";
  if (!keyword) return { title: english ? "AI Trends" : "AI 트렌드 위젯" };
  const title = english ? "AI Trends" : "AI 트렌드";
  const { displayKeyword, summary } = localized(keyword, english);
  return {
    title: `${displayKeyword} — ${title}`,
    description: summary,
    openGraph: {
      title: `${displayKeyword} — Vibenow ${title}`,
      description: summary,
      type: "article",
      siteName: "Vibenow",
    },
  };
}

// ─── Components ───────────────────────────────────────────────────────────────

const TYPE_LABELS: Record<string, string> = {
  news: "뉴스",
  social: "소셜",
  data: "데이터",
};

const TYPE_LABELS_EN: Record<string, string> = {
  news: "News",
  social: "Social",
  data: "Data",
};

function SourceCard({ source, english }: { source: Source; english: boolean }) {
  const displayTitle = (english ? source.title_en : source.title_ko) || source.title;
  return (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      className={styles.sourceCard}
    >
      <div className={styles.sourceImage}>
        <Image
          src={source.image_url}
          alt={displayTitle}
          width={64}
          height={48}
          className="w-full h-full object-cover"
        />
      </div>
      <div className="flex-1 min-w-0">
        <p className={styles.sourceTitle}>
          {displayTitle}
        </p>
        <div className={styles.sourceMeta}>
          <span>{source.domain}</span>
          {source.published_at_utc && (
            <>
              <span>·</span>
              <span>
                {new Date(source.published_at_utc).toLocaleDateString(english ? "en-US" : "ko-KR", { timeZone: "Asia/Seoul" })}
              </span>
            </>
          )}
        </div>
        {source.snippet && (
          <p className={styles.sourceSnippet}>
            {source.snippet}
          </p>
        )}
      </div>
    </a>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function KeywordDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<DetailQuery>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const from = first(query.from)?.toLowerCase();
  const isBurningTheme = from === "burning";
  const backHref = isBurningTheme ? "/burning" : "/app";
  const english = first(query.lang) === "en";
  const backLabel = english
    ? (isBurningTheme ? "Popular" : "Trends")
    : (isBurningTheme ? "타는중 목록" : "트렌드 목록");
  const keyword = await getVisibleKeyword(id, first(query.snapshotId));
  if (!keyword) notFound();
  const { displayKeyword, summary } = localized(keyword, english);

  const sources = await getSourcesByKeyword(keyword.snapshot_id, id);
  const categorized: Record<"news" | "social" | "data", Source[]> = {
    news: [],
    social: [],
    data: [],
  };
  for (const source of sources) {
    const category = classifySourceCategory(source);
    categorized[category].push(source);
  }

  const grouped = (["news", "social", "data"] as const)
    .map((type) => ({
      type,
      label: (english ? TYPE_LABELS_EN : TYPE_LABELS)[type],
      items: categorized[type],
    }))
    .filter((g) => g.items.length > 0);

  return (
    <EditorialShell active={isBurningTheme ? "burning" : "trends"}>
      <article lang={english ? "en" : "ko"} className={styles.readingWidth}>
        {/* Back nav */}
        <Link href={backHref} className={styles.back}>
          ← {backLabel}
        </Link>

        <AppCallout>{english ? "See live AI trends in the Vibenow app" : "Vibenow 앱에서 실시간 AI 트렌드 보기"}</AppCallout>

        {/* Header */}
        <header className={styles.articleHeader}>
          <div className={styles.articleHeading}>
            {!keyword.group_key && (
              <span className={styles.articleRank}>#{keyword.rank}</span>
            )}
            <h1>{displayKeyword}</h1>
            {!keyword.group_key && keyword.is_new && (
              <span className={styles.deltaNew}>
                NEW
              </span>
            )}
          </div>
          <p className={styles.articleSummary}>
            {summary}
          </p>
          <p className={styles.snapshot}>
            {new Date(keyword.snapshot_updated_at_utc).toLocaleString(english ? "en-US" : "ko-KR", {
              timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric",
              hour: "numeric", minute: "2-digit",
            })}{english ? " KST" : " 기준"}
          </p>
        </header>

        {/* Sources by type */}
        <div className={styles.sourceGroups}>
          {grouped.map(({ type, label, items }) => (
            <section key={type}>
              <h2 className={styles.sourceHeading}>
                {label}
              </h2>
              <div className={styles.sourceList}>
                {items.map((source) => (
                  <SourceCard key={source.id} source={source} english={english} />
                ))}
              </div>
            </section>
          ))}

          {grouped.length === 0 && (
            <p className={styles.empty}>
              {english ? "No sources available for this edition." : "이 회차에 표시할 출처가 없습니다."}
            </p>
          )}
        </div>
      </article>
    </EditorialShell>
  );
}
