import assert from "node:assert/strict";
import test from "node:test";
import fixtures from "./fixtures/story_urls.json";
import { releaseMarkers, storyUrl } from "./story_identity";

test("comparison keys match the daily feed contract without replacing raw URLs", () => {
  for (const [input, expected] of fixtures) {
    assert.equal(storyUrl(input!), expected, input!);
    if (expected) assert.equal(storyUrl(expected), expected);
  }
});

test("release, prerelease and build identifiers cannot collapse", () => {
  assert.deepEqual(releaseMarkers("SDK v2.0.1-rc.1"), ["2.0.1-rc.1"]);
  assert.deepEqual(releaseMarkers("SDK 2.0.1"), ["2.0.1"]);
  assert.deepEqual(releaseMarkers("server b13844 B13842"), ["b13842", "b13844"]);
  assert.notDeepEqual(releaseMarkers("v2 Beta"), releaseMarkers("v2"));
});
