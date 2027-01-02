import { z } from "zod";
import type { McpLang } from "./policy";

const text = z.string().trim().min(1);
const stamp = z.iso.datetime({ offset: true });
const source = z.object({
  name: text,
  url: text.refine((value) => {
    try {
      const link = new URL(value);
      return /^https?:$/.test(link.protocol) && !link.username && !link.password && !/\s/.test(value);
    } catch {
      return false;
    }
  }),
});

const feed = z.object({
  version: z.literal(1),
  lang: z.enum(["ko", "en"]),
  generated_at: stamp,
  count: z.number().int().positive(),
  topics: z.array(z.object({
    rank: z.number().int().positive(),
    title: text,
    brief: text,
    type: text,
    sources: z.array(source).min(1),
  })),
  korean_generated_at: stamp.optional(),
  edition_status: z.enum(["ready", "held", "failed"]).optional(),
  delayed: z.boolean().optional(),
});

const english = (value: string) => /[A-Za-z]/.test(value) &&
  !/[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/.test(value);

// Only the publisher's verified edition endpoint includes this status envelope.
// A held update can carry the last verified issue, never a newly drafted one.
export function briefingForTool(input: unknown, lang: McpLang, now = Date.now()) {
  const parsed = feed.safeParse(input);
  if (!parsed.success) return null;
  const issue = parsed.data;
  if (issue.lang !== lang || issue.count !== issue.topics.length ||
      Date.parse(issue.generated_at) > now) return null;

  if (lang === "en") {
    if (!issue.korean_generated_at || Date.parse(issue.korean_generated_at) > now ||
        issue.topics.some((item) => !english(item.title) || !english(item.brief))) return null;
    const current = issue.edition_status === "ready" && issue.delayed === false &&
      issue.generated_at === issue.korean_generated_at;
    const retained = (issue.edition_status === "held" || issue.edition_status === "failed") &&
      issue.delayed === true && Date.parse(issue.generated_at) < Date.parse(issue.korean_generated_at);
    if (!current && !retained) return null;
  }
  return {
    date: issue.generated_at,
    delayed: lang === "en" && issue.delayed === true,
    topics: issue.topics,
  };
}
