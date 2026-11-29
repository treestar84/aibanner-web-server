import test from "node:test";
import assert from "node:assert/strict";
import { buildRecentPodcasts, readRecentPodcasts } from "./podcast";
const latest = {
  date: "2026-10-02",
  episode_id: "podcast-2026-10-02-current",
  audio_url:
    "https://storage.googleapis.com/bucket/podcasts/2026/10/02/podcast-2026-10-02-current.mp3",
  duration_seconds: 300,
  size_bytes: 1000,
};
test("recent podcast metadata preserves the seven day playlist and never requests audio", async () => {
  const urls: string[] = [];
  const items = await readRecentPodcasts(latest, async (url) => {
    urls.push(url);
    return {
      items: [
        {
          name: "podcasts/2026/09/30/podcast-2026-09-30-good.mp3",
          size: "2000",
          updated: "2026-09-30T01:00:00Z",
        },
      ],
    };
  });
  assert.equal(urls.length, 2);
  assert.ok(
    urls.every(
      (url) => url.includes("/storage/v1/b/") && !url.endsWith(".mp3"),
    ),
  );
  assert.equal(items.length, 2);
  assert.equal(items[1].date, "2026-09-30");
  assert.equal(items[1].size_bytes, 2000);
});
test("invalid and future media objects are omitted; metadata listing failure retains latest", async () => {
  const items = buildRecentPodcasts(latest, [
    { name: "../../bad.mp3", size: "2000" },
    {
      name: "podcasts/2026/10/03/podcast-2026-10-03-future.mp3",
      size: "2000",
      updated: "2026-10-03T00:00:00Z",
    },
  ]);
  assert.deepEqual(items, [latest]);
  assert.deepEqual(
    await readRecentPodcasts(latest, async () => {
      throw new Error("Unavailable");
    }),
    [latest],
  );
});
