import { isArticleLink, webArticleImage } from "@/lib/article-link";
import { parsePositivePostId } from "@/lib/community-post";
import { editorText } from "@/lib/editor-text";
import { cache } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { AppCallout, EditorialShell } from "@/app/_components/editorial-shell";
import styles from "@/app/_components/editorial.module.css";
import type { Metadata } from "next";
import { getExpertPickById } from "@/lib/db/queries";
import { stripLeadingTitleLine } from "@/lib/expert-picks-parser";

type Params = Promise<{ id: string }>;

const getVisiblePick = cache(async (id: string, english: boolean) => {
  const numericId = parsePositivePostId(id);
  if (numericId === null) return null;
  const item = await getExpertPickById(numericId);
  if (!item || !item.enabled) return null;
  const text = editorText(item, english);
  return text ? {...item, ...text} : null;
});

export async function pickMetadata(params: Params, english: boolean): Promise<Metadata> {
  const item = await getVisiblePick((await params).id, english);
  const section = english ? "Editor’s picks" : "전문가픽";
  if (!item) return { title: section + " — VibeNow" };

  const image = webArticleImage(item.image_url);
  const description = stripLeadingTitleLine(item.displayBody, item.displayTitle).trim().slice(0, 120);
  return {
    title: item.displayTitle + " — VibeNow " + section,
    description,
    openGraph: {
      title: item.displayTitle,
      description,
      type: "article",
      siteName: "VibeNow",
      ...(isArticleLink(image) ? { images: [{ url: image }] } : {}),
    },
  };
}

export default async function PickArticle(params: Params, english: boolean) {
  const item = await getVisiblePick((await params).id, english);
  if (!item) notFound();

  return (
    <EditorialShell english={english} active="picks">
      <article className={styles.readingWidth}>
        <Link
          href={english ? "/en/expert-picks" : "/expert-picks"}
          className={styles.back}
        >
          ← {english ? "Editor’s picks" : "전문가픽 목록"}
        </Link>

        <AppCallout english={english}>{english ? "Read more editor’s picks in VibeNow" : "VibeNow 앱에서 전문가픽 더 보기"}</AppCallout>

        {item.image_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={webArticleImage(item.image_url)}
            referrerPolicy="no-referrer"
            alt=""
            className={styles.pickHero}
          />
        )}

        <header className={styles.articleHeader}>
          <h1 className={styles.pickTitle}>{item.displayTitle}</h1>
          {item.author_label && (
            <p className={styles.author}>{item.author_label}</p>
          )}
        </header>

        {/* 원문 줄바꿈을 그대로 보존해 렌더링한다 — trim/정규화 금지.
            (본문 첫 줄의 제목 중복은 stripLeadingTitleLine이 제거한다.) */}
        <p className={styles.articleBody}>
          {stripLeadingTitleLine(item.displayBody, item.displayTitle)}
        </p>

        {isArticleLink(item.link_url) && (
          <a
            href={item.link_url}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.originalLink}
          >
            {item.link_domain || item.link_url} ↗
          </a>
        )}
      </article>
    </EditorialShell>
  );
}
