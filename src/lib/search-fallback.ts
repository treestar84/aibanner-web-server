import { createHash } from "node:crypto";

export class SearchUnavailable extends Error {
  constructor(
    public status: 429 | 503,
    public retryAfter = 30,
  ) {
    super("Search temporarily unavailable");
  }
}
export function searchCacheKey(
  query: string,
  language: string,
  limit: number,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        query.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(),
        language,
        limit,
      ]),
    )
    .digest("hex");
}
export interface SearchGuardStore {
  read(key: string): Promise<{ payload: unknown; ageSeconds: number } | null>;
  write(key: string, payload: unknown): Promise<void>;
  lock(key: string): Promise<string | null>;
  unlock(key: string, owner: string): Promise<void>;
  reserve(): Promise<boolean>;
}
export async function guardedSearch(
  key: string,
  produce: () => Promise<unknown>,
  store: SearchGuardStore,
): Promise<{ payload: unknown; stale: boolean }> {
  let cached: Awaited<ReturnType<SearchGuardStore["read"]>>;
  try {
    cached = await store.read(key);
  } catch {
    throw new SearchUnavailable(503);
  }
  if (cached && cached.ageSeconds < 3600)
    return { payload: cached.payload, stale: false };
  const stale = cached && cached.ageSeconds < 86400 ? cached : null;
  let owner: string | null;
  try {
    owner = await store.lock(key);
  } catch {
    throw new SearchUnavailable(503);
  }
  if (!owner) {
    if (stale) return { payload: stale.payload, stale: true };
    throw new SearchUnavailable(429, 5);
  }
  try {
    // Recheck after acquiring the lease (another instance may have just finished).
    const latest = await store.read(key);
    if (latest && latest.ageSeconds < 3600)
      return { payload: latest.payload, stale: false };
    if (!(await store.reserve())) throw new SearchUnavailable(429, 60);
    const payload = await produce();
    await store.write(key, payload);
    return { payload, stale: false };
  } catch (error) {
    if (stale) return { payload: stale.payload, stale: true };
    if (error instanceof SearchUnavailable) throw error;
    throw new SearchUnavailable(503);
  } finally {
    await store.unlock(key, owner).catch(() => {});
  }
}
