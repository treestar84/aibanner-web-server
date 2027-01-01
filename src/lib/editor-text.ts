import type { ExpertPick } from "./db/queries";

type Article = Pick<ExpertPick, "title_ko" | "title_en" | "body_ko" | "body_en">;

/** Do not combine an English headline with an untranslated editorial body. */
export function editorText(item: Article, english: boolean) {
  const displayTitle = english ? item.title_en : item.title_ko;
  const displayBody = english ? item.body_en : item.body_ko;
  if (english && (!displayTitle?.trim() || !displayBody?.trim() ||
      !/[a-zA-Z]/.test(displayBody) || /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/.test(displayTitle + displayBody))) return null;
  return {displayTitle, displayBody};
}
