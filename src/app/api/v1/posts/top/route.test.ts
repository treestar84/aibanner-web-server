import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { neonConfig } from "@neondatabase/serverless";

const routeSource = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

test("top endpoint requires an explicit scope of user, editor, or all", () => {
  assert.match(routeSource, /scope !== "user" && scope !== "editor" && scope !== "all"/);
});

// scope='all'은 위젯의 "커뮤니티" 슬롯처럼 에디터픽/사용자 글을 좋아요 수
// 하나의 순위로 섞어야 하는 곳에서 쓴다 — author_type 필터를 건너뛴다.
test("scope='all' bypasses the author_type filter to rank editor and user posts together", () => {
  assert.match(routeSource, /\$\{scope\}::text = 'all' OR ep\.author_type = \$\{scope\}::text/);
});

test("top endpoint ranks purely by like_count, no manual ORDER BY overrides", () => {
  assert.match(routeSource, /ORDER BY like_count DESC/);
});

test("top endpoint left-joins device_principals so editor rows (no author_device_id) still appear", () => {
  assert.match(routeSource, /LEFT JOIN device_principals dp ON dp\.device_id = ep\.author_device_id/);
});

test("top endpoint falls back to author_label when a post has no linked device", () => {
  assert.match(routeSource, /COALESCE\(dp\.nickname, ep\.author_label\) AS author_nickname/);
});

test("top endpoint exposes a hashed author_key instead of the raw device id", () => {
  assert.match(routeSource, /import \{ authorKeyFor \} from "@\/lib\/author-key"/);
  assert.match(routeSource, /dp\.device_id AS author_device_id/);
  assert.match(routeSource, /author_key: authorKeyFor\(author_device_id as string \| null\)/);
});

test("top endpoint computes is_admin_authored from device presence, without leaking the raw device id", () => {
  assert.match(routeSource, /\(dp\.device_id IS NULL\) AS is_admin_authored/);
});

// I7: 이 라우트도 저장소 표준 바깥쪽 try/catch가 없어 DB 오류가 그대로
// 프레임워크 기본 예외로 새어 나갔다.
test("the handler is wrapped in the repo's standard outer try/catch", () => {
  assert.match(routeSource, /export async function GET\(req: NextRequest\) \{\s*\n\s*try \{/);
  assert.match(routeSource, /console\.error\("\[\/api\/v1\/posts\/top\]\[GET\]", apiFailureKind\(err\)\)/);
  assert.match(routeSource, /return NextResponse\.json\(\{ error: "Internal server error" \}, \{ status: 500 \}\);/);
});

test("게시글 순위는 요청별로 범위를 확인하고 공개 성공 응답만 60초 캐시한다", async (t) => {
  const previous = process.env.DATABASE_URL;
  const previousFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  t.after(() => {
    neonConfig.fetchFunction = previousFetch;
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const limits: number[] = [];
  neonConfig.fetchFunction = async (_url: string, init: RequestInit) => {
    const { params } = JSON.parse(String(init.body));
    limits.push(Number(params.at(-1)));
    return Response.json({ fields: [{ name: "author_device_id", dataTypeID: 25 }], rows: [["private-id"]] });
  };
  const { GET, dynamic } = await import("./route");
  assert.equal(dynamic, "force-dynamic");
  const request = (args: string) => GET(new NextRequest("https://example.invalid/api/v1/posts/top?" + args));
  const invalid = await request("limit=10");
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("Cache-Control"), null);
  for (const value of ["-1", "bad", "5", "500"]) {
    const res = await request("scope=all&limit=" + value);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "public, s-maxage=60");
    const body = await res.json();
    assert.equal(body.scope, "all");
    assert.match(body.items[0].author_key, /^[a-f0-9]{12}$/);
    assert.doesNotMatch(JSON.stringify(body), /private-id|author_device_id/);
  }
  assert.deepEqual(limits, [1, 10, 5, 10]);
  t.mock.method(console, "error", () => {});
  neonConfig.fetchFunction = async () => { throw new Error("private-db-error"); };
  const failed = await request("scope=user");
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get("Cache-Control"), null);
  assert.doesNotMatch(await failed.text(), /private-db-error/);
});
