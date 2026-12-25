import assert from "node:assert/strict";
import test from "node:test";

import type { Keyword } from "@/lib/db/queries";
import {
  indexReusableTopics,
  isPlaceholderSummary,
  MAX_REFRESHES_PER_RUN,
  needsRefresh,
  selectRefreshes,
  type RefreshCandidate,
} from "./summary_reuse";
import { parseTopicIdentity } from "./topic_identity";

const NOW = new Date("2026-12-25T00:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

const row = (keyword: string, summary: string, hours: number, snapshot = `s${hours}`): Keyword =>
  ({
    keyword,
    keyword_id: "shared_id",
    snapshot_id: snapshot,
    summary_short: summary,
    created_at: hoursAgo(hours).toISOString(),
  }) as Keyword;

const find = (rows: Keyword[], keyword: string) =>
  indexReusableTopics(rows, NOW).get(parseTopicIdentity(keyword).key);

test("이름표가 같아도 다른 소식의 요약은 쓰지 않는다", () => {
  const rows = [row("Gemini Live", "제미나이 라이브 설명", 5), row("DeepSeek Harness", "하네스 설명", 30)];
  assert.equal(find(rows, "딥시크 하네스")?.keyword.summary_short, "하네스 설명");
  assert.equal(find(rows, "Gemini Robotics"), undefined);
});

test("베껴 온 요약은 처음 쓴 시각을 찾는다", () => {
  const rows = [row("Gemini Live", "같은 글", 2), row("Gemini Live", "같은 글", 26), row("Gemini Live", "예전 글", 50)];
  assert.deepEqual(find(rows, "Gemini Live")?.writtenAt, hoursAgo(26));
});

test("이레 넘게 나오지 않은 소식은 새로 조사한다", () => {
  assert.equal(find([row("Gemini Live", "글", 24 * 8)], "Gemini Live"), undefined);
});

const candidate = (overrides: Partial<RefreshCandidate> = {}): RefreshCandidate => ({
  keywordId: "k",
  writtenAt: hoursAgo(30),
  isPlaceholder: false,
  storedOriginUrls: ["https://a.com/1"],
  articles: [
    { url: "https://a.com/1", publishedAt: hoursAgo(40).toISOString() },
    { url: "https://b.com/2", publishedAt: hoursAgo(3).toISOString() },
  ],
  ...overrides,
});

test("하루가 지났고 새 기사가 있을 때만 다시 쓴다", () => {
  assert.equal(needsRefresh(candidate(), NOW), true);
  assert.equal(needsRefresh(candidate({ writtenAt: hoursAgo(10) }), NOW), false);
  assert.equal(needsRefresh(candidate({ articles: [{ url: "https://a.com/1", publishedAt: hoursAgo(3).toISOString() }] }), NOW), false);
  assert.equal(needsRefresh(candidate({ articles: [] }), NOW), false);
});

test("요약보다 먼저 나온 기사나 날짜 없는 기사로는 다시 쓰지 않는다", () => {
  assert.equal(needsRefresh(candidate({ articles: [{ url: "https://b.com/2", publishedAt: hoursAgo(31).toISOString() }] }), NOW), false);
  assert.equal(needsRefresh(candidate({ articles: [{ url: "https://b.com/2", publishedAt: null }] }), NOW), false);
});

test("근거 기사가 하나도 안 겹치면 하루를 기다리지 않는다", () => {
  const articles = [{ url: "https://b.com/2", publishedAt: hoursAgo(1).toISOString() }];
  assert.equal(needsRefresh(candidate({ writtenAt: hoursAgo(5), articles }), NOW), true);
});

test("한 회차에 다시 쓰는 수를 넘기지 않고 앞 순위부터 고른다", () => {
  const candidates = Array.from({ length: 8 }, (_, index) => candidate({ keywordId: `k${index}` }));
  assert.deepEqual([...selectRefreshes(candidates, NOW)], ["k0", "k1", "k2"].slice(0, MAX_REFRESHES_PER_RUN));
});

test("제목으로 채워 둔 요약은 바로 다시 쓴다", () => {
  const base = { top_source_title_ko: "제목", top_source_title: "Title" };
  assert.equal(isPlaceholderSummary({ ...base, summary_short: "제목" }), true);
  assert.equal(isPlaceholderSummary({ ...base, summary_short: "X 관련 AI 트렌드가 최근 주목받고 있습니다." }), true);
  assert.equal(isPlaceholderSummary({ ...base, summary_short: "구글이 새 기능을 냈습니다." }), false);
  const placeholder = candidate({ isPlaceholder: true, writtenAt: hoursAgo(1) });
  assert.equal(needsRefresh(placeholder, NOW), true);
  assert.equal(needsRefresh({ ...placeholder, articles: [] }, NOW), false);
});
