import { notFound, redirect } from "next/navigation";
import { parsePositivePostId } from "@/lib/community-post";
import { getPublicCommunityPost } from "@/lib/db/public-community-post";
import styles from "@/app/_components/editorial.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "VibeNow · Community", robots: { index: false, follow: false } };

function sourceUrl(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url;
  } catch { /* Posts can omit their source. */ }
}

export default async function CommunityPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const postId = parsePositivePostId((await params).id);
  if (postId === null) notFound();
  const post = await getPublicCommunityPost(postId);
  if (!post) notFound();
  const english = (await searchParams).lang === "en";
  if (!english && post.hasExpertPage) redirect(`/expert-picks/${postId}`);

  const {item} = post;
  const translated = english && typeof item.body_en === "string" && item.body_en.trim().length > 0;
  const text = String((translated ? item.body_en : item.body) ?? "").trim();
  const [first, ...lines] = text.split(/\r?\n/);
  const section = english ? "Community" : "커뮤니티";
  const title = String((translated ? item.title_en : item.title_ko) ?? "").trim() || first.slice(0, 120) || section;
  const body = first.trim() === title ? lines.join("\n").trimStart() : text;
  const source = sourceUrl(item.link_url);

  return <main className={styles.site} lang={english ? "en" : "ko"}>
    <div className={styles.main}>
      <a className={styles.back} href="/app">VibeNow · {english ? "Trending keywords" : "실시간 키워드"}</a>
      <article className={styles.readingWidth}>
        <header className={styles.articleHeader}>
          <p className={styles.eyebrow}>{section}</p>
          <h1 className={styles.pickTitle} lang={translated ? "en" : "ko"}>{title}</h1>
          {typeof item.author_nickname === "string" && <p className={styles.author}>{item.author_nickname}</p>}
          {english && !translated && <p className={styles.author}>Korean original</p>}
        </header>
        <p className={styles.articleBody} lang={translated ? "en" : "ko"}>{body}</p>
        {source && <a className={styles.originalLink} href={source.href} rel="noopener noreferrer" target="_blank">
          {english ? "Source" : "출처"} · {source.hostname} ↗
        </a>}
      </article>
    </div>
  </main>;
}
