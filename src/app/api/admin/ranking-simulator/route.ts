import { NextRequest, NextResponse } from "next/server";
import {
  getSnapshotCandidates,
  getRankingWeights,
  upsertRankingWeights,
  getRankingSnapshots,
} from "@/lib/db/queries";
import { requireAdminRequest } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const authError = await requireAdminRequest(req);
    if (authError) return authError;
    const snapshotIdParam = req.nextUrl.searchParams.get("snapshotId");

    const [recentSnapshots, weights] = await Promise.all([
      getRankingSnapshots(snapshotIdParam),
      getRankingWeights(),
    ]);
    const selected = snapshotIdParam
      ? recentSnapshots.find((snapshot) => snapshot.snapshot_id === snapshotIdParam)
      : recentSnapshots.find((snapshot) => snapshot.complete) ?? recentSnapshots[0];
    if (snapshotIdParam && !selected) {
      return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
    }
    const candidates = selected?.complete ? await getSnapshotCandidates(selected.snapshot_id) : [];
    return NextResponse.json({
      candidates, weights,
      snapshotId: selected?.snapshot_id ?? null,
      updatedAt: selected?.updated_at_utc ?? null,
      recentSnapshots,
    });
  } catch (err) {
    console.error("[/api/admin/ranking-simulator][GET]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const authError = await requireAdminRequest(req);
    if (authError) return authError;
    const body = (await req.json().catch(() => null)) as {
      recency?: unknown;
      frequency?: unknown;
      authority?: unknown;
      velocity?: unknown;
      engagement?: unknown;
      internal?: unknown;
    } | null;

    if (!body) {
      return NextResponse.json(
        { error: "Request body is required" },
        { status: 400 }
      );
    }

    const parseWeight = (value: unknown, name: string): number => {
      const num = typeof value === "number" ? value : NaN;
      if (!Number.isFinite(num) || num < 0 || num > 1) {
        throw new Error(`${name} must be a number between 0 and 1`);
      }
      return parseFloat(num.toFixed(4));
    };

    const currentWeights = await getRankingWeights();
    const weights = {
      w_recency: parseWeight(body.recency, "recency"),
      w_frequency: parseWeight(body.frequency, "frequency"),
      w_authority: parseWeight(body.authority, "authority"),
      w_velocity: parseWeight(body.velocity, "velocity"),
      w_engagement: parseWeight(body.engagement, "engagement"),
      w_internal:
        body.internal == null
          ? currentWeights.w_internal
          : parseWeight(body.internal, "internal"),
    };

    const saved = await upsertRankingWeights(weights);

    return NextResponse.json({ ok: true, weights: saved });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Internal server error";
    const status = message.includes("must be") ? 400 : 500;
    if (status === 500) {
      console.error("[/api/admin/ranking-simulator][PUT]", err);
    }
    return NextResponse.json({ error: status === 400 ? message : "Internal server error" }, { status });
  }
}
