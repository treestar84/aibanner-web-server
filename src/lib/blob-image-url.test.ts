import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { isAllowedBlobImageUrl } from "./blob-image-url";

function useStore(t: TestContext, id: string) {
  const previous = process.env.BLOB_STORE_ID;
  process.env.BLOB_STORE_ID = id;
  t.after(() => {
    if (previous == null) delete process.env.BLOB_STORE_ID;
    else process.env.BLOB_STORE_ID = previous;
  });
}

const host = "abc123xyz.public.blob.vercel-storage.com";
const draft = "community-posts/1756000000000-k3j9.jpg";
const current = "community-posts/f664aa0c-353b-430c-b37b-d974f0fcd953.webp";

test("accepts the connected Blob store with legacy drafts and current uploads", t => {
  useStore(t, "store_AbC123XyZ");
  for (const path of [draft, current, "community-posts/legacy.jpeg", "community-posts/legacy-ABC.png",
                      "community-posts/legacy.gif"]) {
    assert.equal(isAllowedBlobImageUrl(`https://${host}/${path}`, "community-posts"), true);
  }
  process.env.BLOB_STORE_ID = "abc123xyz";
  const editorial = `https://${host}/expert-picks/old.webp`;
  assert.equal(isAllowedBlobImageUrl(editorial), true);
  assert.equal(isAllowedBlobImageUrl(editorial, "community-posts"), false);
  assert.equal(isAllowedBlobImageUrl(`https://${host}/${current}`), true);
});

test("rejects other stores, non-public hosts, non-HTTPS and unexpected paths", t => {
  useStore(t, "abc123xyz");
  for (const raw of [
    "", "not a url", "data:image/png;base64,iVBORw0KGgo=", "javascript:alert(1)",
    "https://example.com/tracker.gif", "https://i.imgur.com/abc.png",
    `http://${host}/${draft}`, `https://abc123xyz.blob.vercel-storage.com/${draft}`,
    `https://other.public.blob.vercel-storage.com/${draft}`,
    `https://${host}.example.org/${draft}`, `https://example.org/${host}/${draft}`,
    `https://x.${host}/${draft}`, `https://x@${host}/${draft}`,
    `https://${host}:8443/${draft}`, `https://${host}/${draft}?download=1`,
    `https://${host}/${draft}#extra`, `https://${host}/community-posts/file.svg`,
    `https://${host}/community-posts/sub/file.webp`, `https://${host}/content/file.webp`,
    `https://${host}/../${draft}`, `https://${host}/community-posts/path%2Fname.jpg`,
  ]) assert.equal(isAllowedBlobImageUrl(raw), false, raw);
});

test("does not fall back to all public stores when configuration is missing", t => {
  useStore(t, "");
  for (const id of ["", "store_", "store_bad.id", "bad/path", "bad@host"]) {
    process.env.BLOB_STORE_ID = id;
    assert.equal(isAllowedBlobImageUrl(`https://${host}/${current}`), false);
  }
});
