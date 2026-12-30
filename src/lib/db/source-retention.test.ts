import assert from "node:assert/strict";
import test from "node:test";
import { postgresFixture } from "./pg-test-fixture";
import type { SnapshotCandidate, SnapshotEntry } from "./queries";

const snapshot = {
  snapshot_id: "20261226_2151_KST", pipeline_mode: "realtime" as const,
  updated_at_utc: "2026-12-26T12:51:00Z", next_update_at_utc: "2026-12-27T00:10:00Z",
};
function entry(rank: number): SnapshotEntry {
  const url = "https://example.com/" + rank;
  const source = {
    type: "news" as const, title: "출처", title_ko: "출처", title_en: "Source",
    url, domain: "example.com", published_at_utc: "2099-01-01T12:00:00Z",
    snippet: null, image_url: "/images/default-thumbnail.png", provider: "origin",
  };
  return {
    keyword: {
      keyword_id: "model_" + rank, keyword: "Model " + rank, keyword_ko: "모델 " + rank, keyword_en: "Model " + rank,
      rank, delta_rank: 0, is_new: true, score: 1 / rank, score_recency: 1, score_frequency: 1,
      score_authority: 1, score_velocity: 1, score_engagement: 0, score_internal: 0,
      summary_short: rank <= 10 ? "한글 요약" : "", summary_short_en: rank <= 10 ? "Summary" : "",
      bullets_ko: '["요점"]', bullets_en: '["Point"]', primary_type: "news",
      top_source_title: null, top_source_title_ko: null, top_source_title_en: null,
      top_source_url: rank <= 10 ? url : null, top_source_domain: null, top_source_image_url: null,
      group_key: rank === 20 ? "dev-release" : null,
    },
    aliases: ["모델 " + rank, "모델 " + rank],
    sources: rank <= 10 ? [source, { ...source, title: "정정한 출처" }] : [],
  };
}
function candidate({ keyword }: SnapshotEntry): Omit<SnapshotCandidate, "snapshot_id"> {
  return {
    keyword: keyword.keyword, keyword_normalized: keyword.keyword_id, total_score: keyword.score,
    score_recency: 1, score_frequency: 1, score_authority: 1, score_velocity: 1, score_engagement: 0,
    score_internal: 0, source_count: 1, top_source_title: null, top_source_domain: null,
    is_manual: false, policy_delta: 0, stability_delta: 0, manual_delta: 0,
    family_key: null, family_label: null, family_source: null, keyword_kind: null,
    version_kind: null, internal_reason: null,
  };
}

test("네이버 출처 만료 시 같은 회차의 유효한 원문만 연결하고 실패하면 삭제도 취소한다", async (t) => {
  const { db } = await postgresFixture(t);
  const { persistSnapshot, deleteNaverSourcesOlderThan } = await import("./queries");
  const entries = [1, 2, 3, 4, 5].map((rank) => {
    const row = entry(rank);
    const primary = { ...row.sources[0], provider: rank === 3 ? "origin" : "naver" };
    Object.assign(row.keyword, {
      top_source_title: "old", top_source_title_ko: "기존", top_source_title_en: "Old",
      top_source_domain: "old.example", top_source_image_url: "old.png",
    });
    row.sources = [primary, {
      ...primary, provider: rank === 3 ? "naver" : "origin",
      title: "Unrelated", snippet: "Model 2 appears only in this excerpt", url: primary.url + "/unrelated",
    }];
    if (rank === 1 || rank === 5) {
      row.sources.push({
        ...primary, provider: "origin", type: rank === 5 ? "data" : "news",
        title: "Model " + rank + " official", title_ko: "발표", title_en: "Release",
        image_url: "fresh.png", url: rank === 5 ? primary.url : primary.url + "/origin",
      });
    }
    if (rank === 1) {
      row.keyword.summary_short_en = "Model 1 official Orion debut";
      row.sources.push({ ...primary, provider: "origin", title: "Model 1 catalog",
        url: primary.url + "/listing" });
      row.sources.find(s => s.url.endsWith("/origin"))!.title = "Model 1 official Orion";
      row.sources.reverse(); // The listing has the first ID.
    }
    if (rank === 2) {
      const matching = { ...primary, provider: "origin", title: "Model 2" };
      row.sources.push(
        { ...matching, url: "https://example.com/other-type", type: "social" },
        { ...matching, url: "https://example.com/typo", title: "Model 20 is different" },
        { ...matching, url: "https://demo@example.com/topic" },
        { ...matching, url: "https://example.com:8443/custom-port" },
        { ...matching, url: "https://report.koraia.org/article" },
        { ...matching, url: "https://example.com/other-provider", provider: "exa" },
      );
    }
    return row;
  });
  await persistSnapshot(snapshot, entries, [], entries.map(candidate));
  await db.exec(`UPDATE sources SET created_at=NOW()-INTERVAL '8 days'
    WHERE keyword_id <> 'model_4'`);
  const count = async () => (await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM sources WHERE provider='naver'"
  )).rows[0].n;
  assert.equal(await count(), 5);
  await db.exec("ALTER TABLE snapshot_candidates ADD CONSTRAINT stop_replace CHECK (top_source_title <> 'Model 1 official Orion')");
  await assert.rejects(deleteNaverSourcesOlderThan(7), /stop_replace/);
  assert.equal(await count(), 5);
  await db.exec("ALTER TABLE snapshot_candidates DROP CONSTRAINT stop_replace");
  assert.equal(await deleteNaverSourcesOlderThan(7), 4);
  assert.equal(await deleteNaverSourcesOlderThan(7), 0);
  assert.equal(await count(), 1);
  const diagnostics = await db.query(`
    SELECT keyword_normalized, top_source_title, top_source_domain, source_count
    FROM snapshot_candidates WHERE keyword_normalized IN ('model_1','model_2')
    ORDER BY keyword_normalized`, [], { rowMode: "array" });
  assert.deepEqual(diagnostics.rows, [
    ["model_1", "Model 1 official Orion", "example.com", 1],
    ["model_2", null, null, 1],
  ]);
  const rows = (await db.query(`
    SELECT top_source_url, top_source_title, top_source_title_ko, top_source_title_en,
           top_source_domain, top_source_image_url
    FROM keywords ORDER BY rank`, [], { rowMode: "array" })).rows;
  assert.deepEqual(rows, [
    ["https://example.com/1/origin", "Model 1 official Orion", "발표", "Release", "example.com", "fresh.png"],
    [null, null, null, null, null, null],
    ["https://example.com/3", "old", "기존", "Old", "old.example", "old.png"],
    ["https://example.com/4", "old", "기존", "Old", "old.example", "old.png"],
    ["https://example.com/5", "Model 5 official", "발표", "Release", "example.com", "fresh.png"],
  ]);
});

test("source date report matches the rows persisted after deduplication and validation", async (t) => {
  const { db } = await postgresFixture(t);
  const { persistSnapshot } = await import("./queries");
  const row = entry(1);
  const dated = { ...row.sources[0], published_at_utc: "2021-12-21T01:20:09Z" };
  row.sources.push(dated, { ...dated, url: dated.url + "/unknown", provider: "tavily", published_at_utc: "2021-12-21" });
  const result = await persistSnapshot(snapshot, [row], [], [candidate(row)]);
  assert.deepEqual(result.byProvider.origin, { total: 1, missing: 0 });
  assert.deepEqual(result.byProvider.tavily, { total: 1, missing: 1 });
  const counts = await db.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE published_at_utc IS NULL)::int AS missing FROM sources");
  assert.deepEqual(counts.rows[0], { total: result.total, missing: result.missing });
});
