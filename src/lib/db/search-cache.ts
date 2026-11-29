import { sql } from "./client";
import {
  acquireLease,
  releaseLease,
  reserveBudget,
  configuredLimit,
} from "./resource-guards";
import type { SearchGuardStore } from "../search-fallback";

export const searchGuardStore: SearchGuardStore = {
  async read(key) {
    const rows =
      await sql`SELECT payload, EXTRACT(EPOCH FROM (NOW() - refreshed_at)) AS age
      FROM search_result_cache WHERE key = ${key}`;
    return rows.length
      ? { payload: rows[0].payload, ageSeconds: Number(rows[0].age) }
      : null;
  },
  async write(key, payload) {
    await sql`INSERT INTO search_result_cache (key, payload) VALUES (${key}, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET payload = EXCLUDED.payload, refreshed_at = NOW()`;
  },
  async lock(key) {
    const owner = await acquireLease(`search:${key}`, 360);
    if (!owner) return null;
    try {
      for (let slot = 0; slot < 4; slot++) {
        const slotKey = `search-slot:${slot}`;
        const slotOwner = await acquireLease(slotKey, 360);
        if (slotOwner) return JSON.stringify([owner, slotKey, slotOwner]);
      }
    } catch (error) {
      await releaseLease(`search:${key}`, owner);
      throw error;
    }
    await releaseLease(`search:${key}`, owner);
    return null;
  },
  async unlock(key, token) {
    const [owner, slot, slotOwner] = JSON.parse(token) as string[];
    await Promise.all([
      releaseLease(`search:${key}`, owner),
      releaseLease(slot, slotOwner),
    ]);
  },
  reserve: () =>
    reserveBudget(
      "paid-search",
      configuredLimit("SEARCH_FALLBACK_DAILY_LIMIT", 200),
    ),
};
