import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  makeSection,
  packCore,
  validatePackedCore,
  type ContentCore,
  type ContentManifest,
} from "./contract";
import { publishVerifiedCore } from "./publication";

function fixture(): ContentCore {
  const section = (data: Record<string, unknown>) =>
    makeSection(data, "2026-10-13T00:10:00Z");
  return {
    schema: 1,
    lang: "ko",
    sections: {
      trends: section({ items: [{ id: "k1", rank: 1, keyword: "키워드" }] }),
      details: section({ k1: { id: "k1", summary: "본문" } }),
      youtube: section({ items: [] }),
      community: section({
        objects: { "1": { id: 1, body: "글" } },
        indexes: { latest: [1], likes: [], views: [], user: [], editor: [] },
      }),
    },
  };
}
test("unchanged JSON ordering produces identical deterministic gzip bytes/hash", () => {
  const core = fixture();
  const first = packCore(core);
  const second = packCore({
    ...core,
    sections: Object.fromEntries(Object.entries(core.sections).reverse()),
  });
  assert.deepEqual(first.bytes, second.bytes);
  assert.equal(first.sha256, second.sha256);
  assert.equal(validatePackedCore(first.bytes, first.sha256).schema, 1);
});
test("PostgreSQL Date values stay ISO strings and missing array entries remain valid JSON", () => {
  const core = fixture();
  const publishedAt = new Date("2026-10-13T00:10:00.125Z");
  const data = { items: [{ publishedAt, fields: [undefined, "title"] }] };
  core.sections.youtube = makeSection(data, publishedAt);
  const packed = packCore(core);
  const decoded = validatePackedCore(packed.bytes, packed.sha256);
  assert.equal(decoded.sections.youtube.sourcePublishedAt, publishedAt.toISOString());
  assert.deepEqual(decoded.sections.youtube.data, {
    items: [{ publishedAt: publishedAt.toISOString(), fields: [null, "title"] }],
  });
  assert.equal(core.sections.youtube.revision, makeSection(decoded.sections.youtube.data, publishedAt).revision);
});
test("empty/dangling/checksum-corrupt packs cannot promote a manifest", () => {
  const core = fixture();
  (core.sections.community.data.indexes as Record<string, number[]>).latest = [
    99,
  ];
  const packed = packCore(core);
  assert.throws(
    () => validatePackedCore(packed.bytes, packed.sha256),
    /Dangling/,
  );
  assert.throws(() => validatePackedCore(packed.bytes, "wrong"), /checksum/);
  delete core.sections.trends;
  const incomplete = packCore(core);
  assert.throws(
    () => validatePackedCore(incomplete.bytes, incomplete.sha256),
    /Missing/,
  );
});
test("public verification, expired lease and failed upload preserve previous pointer", async () => {
  const packed = packCore(fixture());
  const manifest: ContentManifest = {
    schema: 1,
    lang: "ko",
    publishGeneration: packed.sha256,
    publishedAt: "2026-10-13T00:10:00Z",
    nextExpectedAt: "2026-10-13T02:10:00Z",
    core: {
      path: "core/file.gz",
      sha256: packed.sha256,
      bytes: packed.bytes.length,
      encoding: "gzip",
    },
    sections: {},
  };
  for (const failure of ["upload", "public", "lease"]) {
    let promoted = false;
    await assert.rejects(() =>
      publishVerifiedCore({
        bytes: packed.bytes,
        manifest,
        upload: async () => {
          if (failure === "upload") throw new Error("Upload unavailable");
          return "public-url";
        },
        readPublic: async () =>
          failure === "public" ? Buffer.from("corrupt") : packed.bytes,
        verifyLease: async () => failure !== "lease",
        advance: async () => {
          promoted = true;
          return "new-pointer";
        },
      }),
    );
    assert.equal(promoted, false);
  }
  const order: string[] = [];
  await publishVerifiedCore({
    bytes: packed.bytes,
    manifest,
    upload: async () => {
      order.push("upload");
      return "public-url";
    },
    readPublic: async () => {
      order.push("verify");
      return packed.bytes;
    },
    verifyLease: async () => {
      order.push("lease");
      return true;
    },
    advance: async () => {
      order.push("advance");
      return "new-pointer";
    },
  });
  assert.deepEqual(order, ["upload", "verify", "lease", "advance"]);
});
test("new snapshots remain private until every expected keyword is committed", () => {
  const queries = readFileSync(
    new URL("../db/queries.ts", import.meta.url),
    "utf8",
  );
  const pipeline = readFileSync(
    new URL("../pipeline/snapshot.ts", import.meta.url),
    "utf8",
  );
  assert.match(queries, /publication_status',\s*'completed'\) = 'completed'/);
  assert.match(
    queries,
    /COUNT\(\*\) FROM keywords WHERE snapshot_id=\$\{snapshotId\}\) = \$\{expectedCount\}/,
  );
  const commit = pipeline.indexOf("await persistSnapshot(");
  const candidates = queries.indexOf("writeSnapshotCandidates(snapshotId, candidates)");
  assert.ok(commit > pipeline.indexOf("const lightweightResults = await"));
  assert.ok(candidates > queries.indexOf("INSERT INTO snapshots"));
  assert.ok(candidates < queries.indexOf("await sql.transaction(queries"));
});
