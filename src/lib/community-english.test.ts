import assert from "node:assert/strict";
import test from "node:test";
import { parseCommunityEnglish, withCommunityEnglish } from "./community-english";

test("a legacy post edit omits translation and an explicit blank English body clears it", () => {
  assert.deepEqual(parseCommunityEnglish({ title: "기존 글", body: "본문" }), {});
  assert.deepEqual(parseCommunityEnglish({ bodyEn: "" }), { translation: { title: "", body: "" } });
  assert.deepEqual(parseCommunityEnglish({ titleEn: " Title ", bodyEn: " Text " }), {
    translation: { title: "Title", body: "Text" },
  });
  assert.equal(typeof parseCommunityEnglish({ titleEn: "Title", bodyEn: "  " }).error, "string");
  assert.equal(typeof parseCommunityEnglish({ bodyEn: "x".repeat(1001) }).error, "string");
});

test("English fields are sparse and only present when publishing is enabled", () => {
  const row = { id: 18, body: "원문", body_en: "English", title_en: "Title" };
  const previous = process.env.COMMUNITY_ENGLISH_ENABLED;
  try {
    process.env.COMMUNITY_ENGLISH_ENABLED = "0";
    assert.deepEqual(withCommunityEnglish(row), { id: 18, body: "원문" });
    process.env.COMMUNITY_ENGLISH_ENABLED = "1";
    assert.deepEqual(withCommunityEnglish(row), row);
    assert.deepEqual(withCommunityEnglish({ ...row, body_en: "" }), { id: 18, body: "원문" });
  } finally {
    if (previous === undefined) delete process.env.COMMUNITY_ENGLISH_ENABLED;
    else process.env.COMMUNITY_ENGLISH_ENABLED = previous;
  }
});
