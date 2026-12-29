import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";

type Query = { query: string; params: string[] };

// Neon의 HTTP 응답은 PostgreSQL의 text 형식을 쓴다. ISO 문자열을 그대로
// 넘기면 드라이버가 timestamptz를 null로 읽어 정합성 검사가 무의미해진다.
function pgText(value: unknown, type: number): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    if (type === 1082) return value.toISOString().slice(0, 10);
    return value.toISOString().replace("T", " ").replace("Z", type === 1184 ? "+00" : "");
  }
  if (type === 114 || type === 3802) return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "t" : "f";
  return String(value);
}

/** 실제 Neon 클라이언트가 직렬화한 쿼리를 테스트별 메모리 PostgreSQL에서 실행한다. */
export async function postgresFixture(t: TestContext) {
  const db = new PGlite();
  const original = neonConfig.fetchFunction;
  const database = process.env.DATABASE_URL;
  t.after(async () => {
    neonConfig.fetchFunction = original;
    if (database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = database;
    await db.close();
  });
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const requests: number[] = [];
  const batches: string[][] = [];
  neonConfig.fetchFunction = async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Query & { queries?: Query[] };
    const statements = body.queries ?? [body];
    requests.push(statements.length);
    batches.push(statements.map((statement) => statement.query));
    const results = await db.transaction(async (tx) => {
      const results = [];
      for (const stmt of statements) {
        const result = await tx.query<unknown[]>(stmt.query, stmt.params, { rowMode: "array" });
        const rows = result.rows.map((row) => row.map((v, i) => pgText(v, result.fields[i].dataTypeID)));
        results.push({ ...result, rows });
      }
      return results;
    });
    return Response.json(body.queries ? { results } : results[0]);
  };
  return { db, requests, batches };
}
