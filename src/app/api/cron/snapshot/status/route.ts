import { NextRequest, NextResponse } from "next/server";
import { triggerStatus } from "@/lib/db/snapshot-triggers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Deliberately separate path so a read against a previous deployment cannot execute a pipeline.
export async function GET(req: NextRequest) {
  const reply = (value: object, status: number) =>
    NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return reply({ ok: false }, 401);
  const id = req.headers.get("x-github-run-id");
  if (!id || !/^\d{1,24}$/.test(id)) return reply({ ok: false }, 400);
  try {
    const observed = await triggerStatus(id);
    return observed ? reply(observed, 200) : reply({ ok: false, state: "unknown" }, 404);
  } catch {
    return reply({ ok: false }, 503);
  }
}
