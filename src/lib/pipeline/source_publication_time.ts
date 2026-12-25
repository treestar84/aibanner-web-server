/** A source already retrieved cannot have been published after it was observed. */
export function knownPublicationTime(
  publishedAt: string | Date | null,
  observedAt: string | Date | number = Date.now(),
): string | null {
  if (!publishedAt) return null;
  if (typeof publishedAt === "string" && /^\d{4}-?\d{2}-?\d{2}$/.test(publishedAt.trim())) return null;
  const published = new Date(publishedAt);
  return published.getTime() <= new Date(observedAt).getTime()
    ? published.toISOString()
    : null;
}
