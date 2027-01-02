import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { neonConfig } from "@neondatabase/serverless";

test("v1 errors keep input, database messages and exception objects out of replies and logs", async (t) => {
  const previous = process.env.DATABASE_URL;
  const previousFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  t.after(() => {
    neonConfig.fetchFunction = previousFetch;
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  // Local fixture. No network or live device registration.
  neonConfig.fetchFunction = async () => { throw new Error("fixture-private-details"); };
  const device = await import("./device/me/route");
  const receipts = await import("./receipts/route");
  const flight = await import("./flying/route");
  const shares = await import("./flying/shares/route");
  const posts = await import("./posts/route");
  const item = await import("./posts/[id]/route");
  const request = (method: string) => new NextRequest("https://example.invalid/", {
    method, headers: { authorization: "Bearer local-test-value" },
  });
  const responses = [
    await device.GET(request("GET")), await receipts.POST(request("POST")),
    await flight.GET(request("GET")), await shares.POST(request("POST")),
    await posts.POST(request("POST")), await posts.GET(request("GET")),
    await item.DELETE(request("DELETE"), { params: Promise.resolve({id:"1"}) }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Internal server error" });
  }
  assert.equal(logs.length, responses.length);
  for (const args of logs) {
    assert.equal(args.length, 2);
    assert.match(String(args[0]), /^\[\/api\/v1\/[a-z/[\]-]+\]\[(GET|POST|DELETE)\]$/);
    assert.ok(["database", "timeout", "validation", "internal"].includes(String(args[1])));
    assert.ok(args.every(arg => typeof arg === "string"));
    assert.doesNotMatch(args.join(" "), /fixture-private|local-test-value/);
  }
  const noHeader = await device.GET(new NextRequest("https://example.invalid/"));
  assert.equal(noHeader.status, 401);
  assert.equal(logs.length, responses.length);
});

test("no app route returns or logs the caught exception directly", () => {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const routes = readdirSync(directory, {recursive:true, encoding:"utf8"})
    .filter(file => file === "route.ts" || file.endsWith("/route.ts"));
  assert.ok(routes.length > 0);
  for (const file of routes) {
    const source = readFileSync(join(directory, file), "utf8");
    assert.doesNotMatch(source, /\b(?:err|error)\.message|console\.(?:error|warn)\([^\n]*,\s*(?:err|error)\s*\)/, file);
  }
});
