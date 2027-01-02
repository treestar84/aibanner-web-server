import type { Keyword } from "@/lib/db/queries";

// Editorial review on 2027-01-02. Each change applies to one source and two
// matching openings. A feed date is not a release date or a research milestone.
const reviewed = new Map([
  ["https://pathguided.com/reports/workhorses", {
    // The authors date their preprint December 21, 2026.
    ko: "Pathguided는 2027년 1월 1일, Pi 코딩 에이전트에 ",
    nextKo: "PathGuided 연구팀은 동료 심사 전 보고서에서 Pi 코딩 에이전트에 ",
    en: "On January 1, 2027, Pathguided reported tests of ",
    nextEn: "In a preprint, PathGuided reported tests of ",
  }],
  ["https://syfi.cs.washington.edu/blog/2026-12-30-coral/", {
    // The lab's December 30 article establishes neither a first release nor a January launch.
    ko: "2027년 1월 1일 공개된 Coral은 ", nextKo: "Coral은 ",
    en: "Introduced on January 1, 2027, Coral is ", nextEn: "Coral is ",
  }],
  ["https://arxiv.org/abs/2612.49216", {
    // The date shown on arXiv is the submission date.
    ko: "1월 1일 공개된 연구에서 제안한 SLMCoach는 ", nextKo: "연구진이 제안한 SLMCoach는 ",
    en: "A study released on January 1 introduces SLMCoach, ", nextEn: "A study introduces SLMCoach, ",
  }],
]);

/** Used only when constructing the next edition. Never mutate a published keyword. */
export function reviewedCopyForReuse(row: Keyword): Keyword {
  const edit = row.top_source_url && reviewed.get(row.top_source_url);
  if (!edit || !row.summary_short.startsWith(edit.ko) || !row.summary_short_en?.startsWith(edit.en)) return row;
  return {
    ...row,
    summary_short: edit.nextKo + row.summary_short.slice(edit.ko.length),
    summary_short_en: edit.nextEn + row.summary_short_en.slice(edit.en.length),
  };
}
