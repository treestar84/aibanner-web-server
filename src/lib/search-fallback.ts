import { createHash } from "node:crypto";

export class SearchUnavailable extends Error {
  constructor(
    public status: 429 | 503,
    public retryAfter = 30,
  ) {
    super("Search temporarily unavailable");
  }
}
export function searchLeaseKey(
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
  lock(key: string): Promise<string | null>;
  unlock(key: string, owner: string): Promise<void>;
  reserve(): Promise<boolean>;
}

export async function guardedSearch<T>(
  key: string,
  produce: () => Promise<T>,
  store: SearchGuardStore,
): Promise<T> {
  let owner: string | null;
  try {
    owner = await store.lock(key);
  } catch {
    throw new SearchUnavailable(503);
  }
  if (!owner) throw new SearchUnavailable(429, 5);

  try {
    if (!(await store.reserve())) throw new SearchUnavailable(429, 60);
    return await produce();
  } catch (error) {
    if (error instanceof SearchUnavailable) throw error;
    throw new SearchUnavailable(503);
  } finally {
    await store.unlock(key, owner).catch(() => console.warn("[search] lease release failed"));
  }
}
