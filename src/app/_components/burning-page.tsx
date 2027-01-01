import { keywordViewLifecycleDays } from "@/lib/api/bounded_integer";
import Link from "next/link";
import { EditorialShell } from "@/app/_components/editorial-shell";
import editorial from "@/app/_components/editorial.module.css";
import {
  getActiveManualKeywordIds,
  getHotKeywords,
  getLatestSnapshotWithKeywords,
} from "@/lib/db/queries";
import { filterActiveSnapshotKeywords } from "@/lib/manual-keywords";
import styles from "./burning.module.css";

function formatKST(utcString: string, english: boolean): string {
  return new Date(utcString).toLocaleString(english ? "en-US" : "ko-KR", {
    timeZone: "Asia/Seoul",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function stableHash(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) & 0x7fffffff;
  }
  return hash;
}

function resolveFillRatio(value: number, maxValue: number): number {
  if (maxValue <= 0 || value <= 0) return 0;
  const ratio = value / maxValue;
  if (ratio >= 0.75) return 1;
  if (ratio >= 0.4) return 0.5;
  if (ratio >= 0.2) return 0.25;
  return 0.08;
}

export default async function BurningPage(english: boolean) {
  const prefix = english ? "/en" : "";
  const snapshot = await getLatestSnapshotWithKeywords("realtime");

  if (!snapshot) {
    return (
      <EditorialShell english={english} active="burning">
        <section>
          <Link
            href={prefix + "/app"}
            className={editorial.back}
          >
            ← {english ? "Live trends" : "트렌드 목록"}
          </Link>
          <div className={editorial.empty}>
            <p>{english ? "No popular topics are available yet." : "아직 타는중 데이터가 없습니다."}</p>
          </div>
        </section>
      </EditorialShell>
    );
  }

  const lifecycleDays = keywordViewLifecycleDays();
  const hotKeywords = await getHotKeywords(
    lifecycleDays,
    100,
    10,
    "realtime"
  );
  const activeManualKeywordIds = await getActiveManualKeywordIds("realtime");
  const visibleHotKeywords = filterActiveSnapshotKeywords(
    hotKeywords,
    activeManualKeywordIds
  ).slice(0, 30);
  const maxViewCount = visibleHotKeywords.reduce(
    (max, item) => Math.max(max, item.view_count),
    0
  );
  const arranged = [...visibleHotKeywords].sort(
    (a, b) => stableHash(a.keyword_id) - stableHash(b.keyword_id)
  );

  return (
    <EditorialShell english={english} active="burning">
      <section>
        <header className="mb-6">
          <Link
            href={prefix + "/app"}
            className={editorial.back}
          >
            ← {english ? "Live trends" : "트렌드 목록"}
          </Link>

          <div className={styles.banner}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={editorial.eyebrow}>THE HEAT INDEX</p>
                <h1 className={styles.title}>
                  {english ? "Popular keywords" : "타는중 키워드"}
                </h1>
                <p className={editorial.description}>
                  {english ? `Most viewed keywords in the live top 10 over the past ${lifecycleDays === 1 ? "day" : lifecycleDays + " days"}.` : `최근 ${lifecycleDays}일 동안 realtime Top 10에 진입한 뒤 조회가 쌓인 키워드`}
                </p>
              </div>
              <span className={styles.fireBadge}>LIVE HEAT</span>
            </div>
            <p className={styles.updated}>
              {english ? "Updated" : "업데이트:"} {formatKST(snapshot.updated_at_utc, english)} KST
            </p>
          </div>
        </header>

        {arranged.length === 0 ? (
          <div className={editorial.empty}>
            {english ? "No recent views yet." : `최근 ${lifecycleDays}일 조회 데이터가 아직 없습니다.`}
          </div>
        ) : (
          <div className={styles.cloud}>
            {arranged.map((item) => {
              const displayKeyword = (english ? item.keyword_en : item.keyword_ko) || item.keyword;
              const fillRatio = resolveFillRatio(item.view_count, maxViewCount);
              const seed = stableHash(item.keyword_id);
              const jitter = seed % 8;
              const delaySeconds = (seed % 11) * 0.31;
              return (
                <Link
                  key={item.keyword_id}
                  href={`/k/${encodeURIComponent(item.keyword_id)}?from=burning&snapshotId=${encodeURIComponent(item.snapshot_id)}${english ? "&lang=en" : ""}`}
                  prefetch={false}
                  className={styles.tag}
                  style={
                    {
                      marginLeft: `${jitter}px`,
                      ["--burn-fill" as string]: `${fillRatio * 100}%`,
                      ["--burn-delay" as string]: `${delaySeconds}s`,
                    } as React.CSSProperties
                  }
                >
                  <span className={styles.tagFill} />
                  <span className={styles.tagInner}>
                    <span className={styles.metaSlot} aria-hidden>
                      <span className={styles.fireIcon}>🔥</span>
                      <span className={styles.countText}>
                        {formatCount(item.view_count)}
                      </span>
                    </span>
                    <span className={styles.keywordText}>{displayKeyword}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </EditorialShell>
  );
}
