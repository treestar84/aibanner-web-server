import { sql } from "./client";
import { buildEvidenceNames, classifyEvidence, prepareArticle } from "../pipeline/evidence_match";
import { isAllowedEvidence } from "../pipeline/keyword_boost_policy";
import { summaryRepresentative } from "../pipeline/representative_evidence";
import { evaluateSourceQuality } from "../pipeline/source_quality";

interface Replacement {
  id: number;
  snapshot_id: string;
  keyword_id: string;
  keyword: string;
  primary_type: string;
  summary_short: string;
  summary_short_en: string;
  top_source_url: string;
  type: string;
  title: string;
  snippet: string | null;
  url: string;
  domain: string;
  provider: string | null;
}

// Never extend a provider's retention period or search for a substitute.
// Prefer a surviving copy of the same document. A different article must
// independently name the subject in its title, not just in a snippet.
function selectReplacement(rows: Replacement[]) {
  const topic = rows[0];
  const names = buildEvidenceNames(topic.keyword, []);
  // Prefer a named event over a generic product listing when quality scores
  // tie, including when the same headline is syndicated by multiple feeds.
  const context = (topic.summary_short || "") + " " + (topic.summary_short_en || "");
  const anchors = new Set(context.normalize("NFKC").match(/[A-Z][a-zA-Z0-9-]{3,}\b|[가-힣]{3,}/g) ?? []);
  const eligible = rows.flatMap(row => {
    const url = URL.parse(row.url);
    if (!row.title.trim() || !url || url.protocol !== "https:" || url.username ||
        url.password || url.port || !isAllowedEvidence(row)) return [];
    const same = row.url === topic.top_source_url;
    if (!same && (row.provider !== "origin" || row.type !== topic.primary_type)) return [];
    const quality = evaluateSourceQuality(row);
    if (quality.reasons.includes("suspicious_domain")) return [];
    const title = classifyEvidence(names, prepareArticle({ title: row.title, summary: "" }));
    const exact = row.title.normalize("NFKC").toLowerCase() === topic.keyword.normalize("NFKC").toLowerCase();
    if (!same && (!quality.passesThreshold || !(title === "title" || exact))) return [];
    const words = new Set(row.title.normalize("NFKC").match(/[a-zA-Z0-9-]+|[가-힣]+/g) ?? []);
    const eventHits = [...anchors].filter(word => words.has(word)).length;
    return [{ ...row, same, score: quality.relevanceScore, eventHits }];
  }).sort((a, b) => Number(b.same) - Number(a.same) || b.score - a.score ||
    b.eventHits - a.eventHits || a.id - b.id);
  if (eligible[0]?.same) return eligible[0];
  return summaryRepresentative(eligible, topic.keyword, {
    summaryKo: topic.summary_short || "",
    summaryEn: topic.summary_short_en || "",
  }, eligible[0]);
}

export async function expireNaverSources(naverDays: number): Promise<number> {
  // Scope to the affected stories only. If a source disappears after this
  // read, the write below clears its metadata instead of restoring stale data.
  const options = await sql`
    SELECT DISTINCT s.id, k.snapshot_id, k.keyword_id, k.keyword, k.primary_type,
      k.summary_short, k.summary_short_en, k.top_source_url,
      s.title, s.snippet, s.url, s.domain, s.type, s.provider
    FROM sources old
    JOIN keywords k ON k.snapshot_id = old.snapshot_id AND k.keyword_id = old.keyword_id
      AND k.top_source_url = old.url
    JOIN sources s ON s.snapshot_id = k.snapshot_id AND s.keyword_id = k.keyword_id
      AND (s.url = k.top_source_url OR (s.provider = 'origin' AND s.type = k.primary_type))
    WHERE old.provider = 'naver' AND old.created_at < NOW() - (${naverDays} * INTERVAL '1 day')
      AND (s.provider IS DISTINCT FROM 'naver' OR s.created_at >= NOW() - (${naverDays} * INTERVAL '1 day'))
  ` as Replacement[];
  const byStory = new Map<string, Replacement[]>();
  for (const row of options) {
    const key = JSON.stringify([row.snapshot_id, row.keyword_id]);
    const group = byStory.get(key) ?? [];
    group.push(row);
    byStory.set(key, group);
  }
  const selected = [...byStory.values()].flatMap(rows => {
    const next = selectReplacement(rows);
    return next ? [next.id] : [];
  });

  // Data-modifying CTEs share one snapshot. Explicitly exclude deleted IDs.
  // Keep the ranking inputs and scores intact, synchronizing only display fields.
  const [result] = await sql`
    WITH expired AS (
      DELETE FROM sources
      WHERE provider = 'naver' AND created_at < NOW() - (${naverDays} * INTERVAL '1 day')
      RETURNING id, snapshot_id, keyword_id, url
    ), refreshed AS (
      UPDATE keywords k SET (
        top_source_title, top_source_title_ko, top_source_title_en,
        top_source_url, top_source_domain, top_source_image_url
      ) = (
        SELECT s.title, COALESCE(s.title_ko, s.title), COALESCE(s.title_en, s.title),
               s.url, s.domain, s.image_url
        FROM sources s
        WHERE s.snapshot_id = k.snapshot_id AND s.keyword_id = k.keyword_id
          AND s.id = ANY(${selected}::int[])
          AND NOT EXISTS (SELECT 1 FROM expired e WHERE e.id = s.id)
          AND (s.url = k.top_source_url OR (s.type = k.primary_type AND s.provider = 'origin'))
      )
      WHERE EXISTS (
        SELECT 1 FROM expired e WHERE k.snapshot_id = e.snapshot_id
          AND k.keyword_id = e.keyword_id AND k.top_source_url = e.url
      )
      RETURNING k.snapshot_id, k.keyword_id, k.top_source_title, k.top_source_domain
    ), synced AS (
      UPDATE snapshot_candidates c
      SET top_source_title = r.top_source_title, top_source_domain = r.top_source_domain
      FROM refreshed r
      WHERE c.snapshot_id = r.snapshot_id AND c.keyword_normalized = r.keyword_id
    )
    SELECT COUNT(*)::int AS removed FROM expired
  `;
  return result.removed;
}
