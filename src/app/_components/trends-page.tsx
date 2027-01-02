import { webArticleImage } from "@/lib/article-link";
import { editionSummary } from "@/lib/edition-copy";
import { buildFreshness } from "@/lib/api/freshness";
import { filterActiveSnapshotKeywords, isManualKeywordId } from "@/lib/manual-keywords";
import { getActiveManualKeywordIds, getLatestSnapshotWithKeywords, getTopKeywords } from "@/lib/db/queries";
import Link from "next/link";
import Image from "next/image";
import { EditorialShell } from "@/app/_components/editorial-shell";
import styles from "@/app/_components/editorial.module.css";

function formatKST(utcString: string, english: boolean): string {
  const d = new Date(utcString);
  return d.toLocaleString(english ? "en-US" : "ko-KR", {
    timeZone: "Asia/Seoul",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function DeltaBadge({ delta, isNew }: { delta: number; isNew: boolean }) {
  if (isNew) {
    return (
      <span className={styles.deltaNew}>
        NEW
      </span>
    );
  }
  if (delta > 0)
    return (
      <span className={styles.delta}>▲{delta}</span>
    );
  if (delta < 0)
    return (
      <span className={styles.deltaDown}>▼{Math.abs(delta)}</span>
    );
  return <span className={styles.deltaStill}>━</span>;
}

export default async function TrendsPage(english: boolean) {
  const snapshot = await getLatestSnapshotWithKeywords();

  if (!snapshot) {
    return (
      <EditorialShell english={english} active="trends">
        <h1 className="sr-only">{english ? "AI trends" : "AI 트렌드 실검"}</h1>
        <p className={styles.empty}>{english ? "No trends are available yet. Please check back soon." : "아직 데이터가 없습니다. 잠시 후 다시 확인해주세요."}</p>
      </EditorialShell>
    );
  }

  const ranked = (await getTopKeywords(snapshot.snapshot_id, 10)).filter(
    (keyword) => !keyword.group_key,
  );
  const keywords = ranked.some((kw) => isManualKeywordId(kw.keyword_id))
    ? filterActiveSnapshotKeywords(ranked, await getActiveManualKeywordIds(snapshot.pipeline_mode))
    : ranked;
  const freshness = buildFreshness(snapshot.updated_at_utc, snapshot.next_update_at_utc, new Date(), snapshot.publication_times);
  const missed = freshness.coverage?.missed ?? 0;
  const nextLabel = freshness.scheduleStatus === "delayed"
    ? (english ? "The next update is delayed." : "다음 업데이트가 늦어지고 있습니다.")
    : freshness.scheduleStatus === "incomplete"
    ? (english ? `${missed} scheduled ${missed === 1 ? "update was" : "updates were"} missed today.` : `오늘 예정된 발행 중 ${missed}회가 누락됐습니다.`)
    : freshness.overdueSec === null ? ""
    : freshness.overdueSec > 0 ? (english ? "Preparing the next update." : "새 소식을 준비하고 있습니다.")
    : (english ? "Next update " : "다음 업데이트 예정 ") + formatKST(snapshot.next_update_at_utc, english) + " KST";

  return (
    <EditorialShell english={english} active="trends">
      <header className={styles.intro}>
        <div>
          <p className={styles.eyebrow}>THE DAILY CONTEXT</p>
          <h1>{english ? "Live AI trends" : "지금, AI의 흐름."}</h1>
          <p className={styles.description}>{english ? "Follow what’s changing and read the original reporting." : "빠르게 바뀌는 소식 속에서, 알아둘 맥락을 읽어보세요."}</p>
        </div>
        <p className={styles.freshness}>
          <span>{english ? "Updated" : "업데이트:"} {formatKST(snapshot.updated_at_utc, english)} KST</span>
          {nextLabel && <span>{nextLabel}</span>}
        </p>
      </header>

      <aside className={styles.editorNote}>
        <span>One keyword, many perspectives.</span>
        <p>{english ? "AI-generated summaries can contain errors. Check the linked sources for details." : "순위는 흐름을, 출처는 맥락을 보여줍니다. 궁금한 키워드 하나에서 시작해 보세요."}</p>
      </aside>

      <section aria-labelledby="keyword-list-heading">
        <div className={styles.sectionHeading}>
          <h2 id="keyword-list-heading">{english ? "Top keywords" : "지금의 관심, 열 개의 키워드."}</h2>
          <span>THE KEYWORD INDEX</span>
        </div>
        <ol className={styles.trendList}>
          {keywords.map((kw) => {
            const displayKeyword = (english ? kw.keyword_en : kw.keyword_ko) || kw.keyword;
            return (
              <li key={kw.keyword_id}>
                <Link
                  href={`/k/${encodeURIComponent(kw.keyword_id)}?snapshotId=${encodeURIComponent(snapshot.snapshot_id)}${english ? "&lang=en" : ""}`}
                  prefetch={false}
                  className={styles.trendLink}
                >
                  <span className={styles.rank}>{kw.rank}</span>
                  <div className={styles.storyCopy}>
                    <div className={styles.storyHeading}>
                      <h2>{displayKeyword}</h2>
                      <DeltaBadge delta={kw.delta_rank} isNew={kw.is_new} />
                    </div>
                    <p className={styles.summary}>{english ? editionSummary(kw, true) || "English summary unavailable." : kw.summary_short}</p>
                    {kw.top_source_domain && <p className={styles.domain}>{kw.top_source_domain}</p>}
                  </div>
                  {kw.top_source_image_url && (
                    <div className={styles.thumbnail}>
                      <Image
                        src={webArticleImage(kw.top_source_image_url)}
                        referrerPolicy="no-referrer"
                        alt={displayKeyword}
                        width={56}
                        height={56}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                </Link>
              </li>
            );
          })}
        </ol>
      </section>
      <p className={styles.snapshot}>Snapshot ID: {snapshot.snapshot_id}</p>
    </EditorialShell>
  );
}
