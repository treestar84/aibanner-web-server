import { createHash } from "node:crypto";

/** The representative URL may change while the underlying set stays identical.
 * Keep identity parameters, discard tracking parameters, and ignore row order. */
export function evidenceId(urls: readonly string[]): string | undefined {
  const keys = new Set<string>();
  for (const raw of urls) {
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_.*|fbclid|gclid|ref)$/i.test(key)) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      // KORAIA identifies each item by its fragment on the same landing page.
      if (!/^#article-\d+$/.test(url.hash)) url.hash = "";
      keys.add(url.href);
    } catch { /* Invalid links carry no evidence. */ }
  }
  if (!keys.size) return undefined;
  return createHash("sha256").update(JSON.stringify([...keys].sort())).digest("hex");
}
