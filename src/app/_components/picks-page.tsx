import { webArticleImage } from "@/lib/article-link";
import { editorText } from "@/lib/editor-text";
import Link from "next/link";
import { EditorialShell } from "@/app/_components/editorial-shell";
import styles from "@/app/_components/editorial.module.css";
import { listExpertPicks } from "@/lib/db/queries";
import { stripLeadingTitleLine } from "@/lib/expert-picks-parser";

function truncate(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength)}…`;
}

// 앱(둘러보기)은 최신 15개만 보여주지만, 웹은 과거 글도 찾아볼 수 있도록
// 더 넉넉하게 최대 50개까지 보여준다.
const WEB_LIST_LIMIT = 50;

export default async function ExpertPicksPage(english: boolean) {
  const prefix = english ? "/en" : "";
  const rows = await listExpertPicks(true, WEB_LIST_LIMIT);
  const items = rows.flatMap((row) => {
    const text = editorText(row, english);
    return text ? [{...row, ...text}] : [];
  });

  return (
    <EditorialShell english={english} active="picks">
      <section>
        <Link href={prefix + "/app"} className={styles.back}>← {english ? "Live trends" : "트렌드 목록"}</Link>
        <header className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>THE EDITOR’S PICKS</p>
            <h1>{english ? "Editor’s picks" : "전문가픽"}</h1>
            <p className={styles.description}>{english ? "AI stories selected by our editors." : "전문가가 직접 골라 전하는 AI 소식"}</p>
          </div>
        </header>

        {items.length === 0 ? (
          <div className={styles.empty}>
            {english ? "No editor’s picks are available in English yet." : "아직 등록된 전문가픽이 없습니다."}
          </div>
        ) : (
          <div className={styles.picksList}>
            {items.map((item) => (
              <Link
                key={item.id}
                href={`${prefix}/expert-picks/${item.id}`}
                prefetch={false}
                className={styles.pickCard}
              >
                {item.image_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={webArticleImage(item.image_url)}
                    referrerPolicy="no-referrer"
                    alt=""
                    className={styles.pickImage}
                  />
                )}
                <div className={styles.pickCopy}>
                  <h2>
                    {item.displayTitle}
                  </h2>
                  <p className={styles.summary}>
                    {truncate(stripLeadingTitleLine(item.displayBody, item.displayTitle), 120)}
                  </p>
                  <div className={styles.pickMeta}>
                    {item.author_label && <span>{item.author_label}</span>}
                    {item.author_label && item.link_domain && <span>·</span>}
                    {item.link_domain && <span>{item.link_domain}</span>}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </EditorialShell>
  );
}
