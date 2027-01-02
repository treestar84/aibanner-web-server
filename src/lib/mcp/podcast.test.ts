import assert from "node:assert/strict";
import test from "node:test";
import { currentPodcast, podcastForTool } from "./podcast";

const now = new Date("2027-01-02T05:00:00+09:00");
const id = "podcast-2026-12-27-0123456789ab";
const sample = {
  episode_id: id, date: "2026-12-27", generated_at: "2026-12-27T09:55:00+09:00",
  title: "AI 뉴스", description: "주간 소식", status: "ready",
  audio_url: `https://storage.googleapis.com/vibenow-podcasts-ai-news-458516/podcasts/2026/12/27/${id}.mp3`,
  duration_seconds: 295, source_count: 5,
  hosts: [null, {}, { id: 12 }, { id: " " }, { id: "로로", private: "omit" }],
  source_hash: "omit", script_hash: "omit",
};

test("MCP accepts the same 3–20 source broadcasts as the app and returns only public fields", () => {
  for (const count of [3, 5, 6, 7, 20]) {
    const item = podcastForTool({ ...sample, source_count: count }, now);
    const data = currentPodcast(item, +now);
    assert.ok(data);
    assert.equal(data.audio_url, sample.audio_url);
    assert.deepEqual(data.hosts, [{ name: "로로" }]);
    assert.deepEqual(Object.keys(data).sort(),
      ["audio_url", "date", "description", "duration_seconds", "hosts", "note", "title"]);
  }
});

test("MCP rejects invalid metadata, untrusted media and episodes that are not released yet", () => {
  for (const change of [
    { source_count: 2 }, { source_count: 21 }, { source_count: 3.1 },
    { status: "pending" }, { title: "" }, { description: {} }, { duration_seconds: -1 },
    { generated_at: new Date(+now + 1).toISOString() }, { generated_at: "bad" },
    { audio_url: "https://example.org/unsafe.mp3" }, { cdn_url: sample.audio_url + "?x" },
    { episode_id: "podcast-2026-12-28-0123456789ab" }, { expires_at: now.toISOString() },
  ]) {
    assert.equal(podcastForTool({ ...sample, ...change }, now), null);
  }
  assert.equal(currentPodcast(null), null);
});

test("a cache hit stops returning the episode exactly at the expiry timestamp", () => {
  const item = podcastForTool({ ...sample, expires_at: new Date(+now + 30_000).toISOString() }, now);
  assert.ok(currentPodcast(item, +now + 29_999));
  assert.equal(currentPodcast(item, +now + 30_000), null);
});
