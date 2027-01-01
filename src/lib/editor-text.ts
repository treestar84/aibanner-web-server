import type { ExpertPick } from "./db/queries";
import { articleImage, isArticleLink } from "./article-link";

type Article = Pick<ExpertPick, "title_ko" | "title_en" | "body_ko" | "body_en">;
const hangul = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/;

/** Do not combine an English headline with an untranslated editorial body. */
export function editorText(item: Article, english: boolean) {
  const displayTitle = english ? item.title_en : item.title_ko;
  const displayBody = english ? item.body_en : item.body_ko;
  if (english && (!displayTitle?.trim() || !displayBody?.trim() ||
      !/[a-zA-Z]/.test(displayBody) || hangul.test(displayTitle + displayBody))) return null;
  return { displayTitle, displayBody };
}

export function publicEditorPick(row: ExpertPick, english: boolean) {
  const text = editorText(row, english);
  if (!text || !row.enabled) return null;
  const link = isArticleLink(row.link_url) ? row.link_url : "";
  return {
    id: row.id,
    title: text.displayTitle,
    body: text.displayBody,
    imageUrl: row.image_url ? articleImage(row.image_url) : "",
    linkUrl: link,
    linkDomain: link ? row.link_domain : "",
    authorLabel: row.author_label,
    viewCount: row.view_count,
    createdAt: row.created_at,
  };
}
