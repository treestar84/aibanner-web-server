import assert from "node:assert/strict";
import test from "node:test";
import { buildRecentPodcasts, isPlayablePodcast, podcastSection, readRecentPodcasts } from "./podcast";

const now = new Date("2027-01-03T12:00:00Z");
const make = (date: string) => {
  const id = "podcast-" + date + "-a1b2c3d4e5f6";
  return {
    status: "ready", date, episode_id: id,
    audio_url: "https://storage.googleapis.com/vibenow-podcasts-ai-news-458516/podcasts/" +
      date.replaceAll("-", "/") + "/" + id + ".mp3",
    duration_seconds: 295, source_count: 5, generated_at: date + "T09:00:00.123456+09:00",
  };
};
const latest = make("2027-01-03");
const prior = make("2026-12-27");

test("only published, valid weekly metadata is used across a year boundary", async () => {
  const urls: string[] = [];
  const episodes = await readRecentPodcasts(latest, async url => {
    urls.push(url);
    return { schema_version: 1, episodes: [latest, prior, prior, make("2027-01-10"),
      { ...make("2026-12-20"), source_count: 2 }, { name: "podcasts/example.mp3", size: "2000" }] };
  }, now);
  assert.deepEqual(urls, ["https://ainews-amber.vercel.app/podcasts/index.json"]);
  assert.deepEqual(episodes, [latest, prior]);
  assert.deepEqual(buildRecentPodcasts(latest, [null, {}, prior], now), [latest, prior]);
});

test("invalid, expired or redirected episodes never become playable", async () => {
  for (const count of [3, 5, 7, 20]) {
    assert.ok(isPlayablePodcast({ ...latest, source_count: count }, now));
  }
  for (const change of [
    ...[2, 21, 3.5, "", null, true].map(source_count => ({ source_count })),
    { status: "pending" }, { expires_at: "2027-01-03T21:00:00+09:00" },
    { expires_at: "bad" }, { duration_seconds: 0 }, { generated_at: "2027-01-05T00:00:00Z" },
    { generated_at: "2027-01-03T00:00:00" }, { date: "2026-12-27" },
    { audio_url: "https://example.org/a.mp3" }, { cdn_url: "https://example.org/a.mp3" },
    { audio_url: latest.audio_url + "?redirect=bad" },
  ]) {
    assert.equal(isPlayablePodcast({ ...latest, ...change }, now), false);
  }
  assert.deepEqual(await readRecentPodcasts(latest, async () => { throw new Error("Unavailable"); }, now), [latest]);
  assert.deepEqual(await readRecentPodcasts({ ...latest, source_count: 1 }, async () => assert.fail(), now), []);
});

test("carried sections retain the later episode and recheck expiry on each use", () => {
  const good = podcastSection([latest, prior], undefined, now)!;
  const carried = podcastSection([prior], good, now)!;
  assert.equal(carried.status, "carried");
  assert.equal(carried.revision, good.revision);
  const expiry = "2027-01-03T12:01:00Z";
  const ending = podcastSection([{ ...latest, expires_at: expiry }], undefined, now);
  assert.equal(podcastSection([], ending, new Date(expiry)), undefined);
  const mixed = podcastSection([latest, { ...prior, expires_at: expiry }], undefined, now);
  assert.deepEqual(podcastSection([], mixed, new Date(expiry))?.data.recent, [latest]);
});

test("목록이 월을 넘으면 같은 날짜의 최신 발행 정보와 실제 출처·길이를 사용한다", async () => {
  const current = make("2026-10-02");
  const older = make("2026-09-30");
  const corrected = { ...older, source_count: 8, duration_seconds: 321, generated_at: "2026-10-01T03:00:00Z" };
  const result = await readRecentPodcasts(current, async () => ({
    schema_version: 1, episodes: [older, corrected, make("2026-09-31"), null,
      { ...make("2026-09-27"), source_count: 0 }, { ...make("2026-09-25"), audio_url: older.audio_url }],
  }), now);
  assert.deepEqual(result, [current, corrected]);
});
