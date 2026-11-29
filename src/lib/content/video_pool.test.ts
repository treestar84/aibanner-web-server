import test from "node:test";
import assert from "node:assert/strict";
import { selectVideoPool } from "./video_pool";
import type { YouTubeVideoType } from "@/lib/youtube-video-type";
const rows = (prefix: string, count: number, type: YouTubeVideoType) =>
  Array.from({ length: count }, (_, i) => ({
    video_id: `${prefix}${i}`,
    video_type: type,
  }));
test("many manual shorts do not push the promised longform pool out of the bundle", () => {
  const pool = selectVideoPool({
    manual: rows("manual", 80, "shorts"),
    all: rows("all", 50, "longform"),
    longform: rows("long", 20, "longform"),
    shorts: rows("short", 20, "shorts"),
  });
  assert.equal(pool.slice(0, 50).length, 50);
  assert.equal(pool.filter((v) => v.video_type === "longform").length, 20);
  assert.equal(new Set(pool.map((v) => v.video_id)).size, pool.length);
  assert.ok(pool.length <= 90);
});
test("shared videos are stored once while preserving all/filter order", () => {
  const all = [...rows("l", 25, "longform"), ...rows("s", 25, "shorts")];
  const pool = selectVideoPool({
    manual: [],
    all,
    longform: all.slice(0, 20),
    shorts: all.slice(25, 45),
  });
  assert.deepEqual(pool, all);
  assert.equal(pool.length, 50);
});
