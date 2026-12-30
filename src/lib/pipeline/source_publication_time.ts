import { z } from "zod";

const instant = z.iso.datetime({ offset: true });
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const rfcDate = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}:\d{2}(?::\d{2})?) (GMT|UTC|[+-]\d{2}:?\d{2})$/i;

function explicitInstant(value: string): string | null {
  let raw = value.trim();
  const rfc = rfcDate.exec(raw);
  if (rfc) {
    const [, day, month, year, time, zone] = rfc;
    const number = months.findIndex(m => m.toLowerCase() === month.toLowerCase()) + 1;
    raw = `${year}-${String(number).padStart(2, "0")}-${day.padStart(2, "0")}T${time}${/^(?:GMT|UTC)$/i.test(zone) ? "Z" : zone}`;
  }
  // Accept PostgreSQL timestamptz text and numeric RFC offsets, but never let
  // the runner's local timezone or Date's calendar rollover supply missing data.
  raw = raw.replace(/^(\d{4}-\d\d-\d\d) /, "$1T")
    .replace(/(T.+[+-]\d\d)$/, "$1:00")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  return instant.safeParse(raw).success ? raw : null;
}

/** A source already retrieved cannot have been published after it was observed. */
export function knownPublicationTime(
  publishedAt: string | Date | null,
  observedAt: string | Date | number = Date.now(),
): string | null {
  const exact = typeof publishedAt === "string" ? explicitInstant(publishedAt) : publishedAt;
  if (!exact) return null;
  const published = new Date(exact);
  return published.getTime() <= new Date(observedAt).getTime()
    ? published.toISOString()
    : null;
}

/** Count only de-duplicated rows going into this snapshot. No URLs or raw values in reports. */
export function publicationDateHealth(rows: readonly { provider: string | null; published_at_utc: string | null }[]) {
  const byProvider = {
    origin: { total: 0, missing: 0 }, tavily: { total: 0, missing: 0 },
    exa: { total: 0, missing: 0 }, naver: { total: 0, missing: 0 }, other: { total: 0, missing: 0 },
  };
  let missing = 0;
  for (const { provider, published_at_utc } of rows) {
    const group = provider === "origin" || provider === "tavily" || provider === "exa" || provider === "naver"
      ? byProvider[provider] : byProvider.other;
    group.total++;
    if (!published_at_utc) {
      group.missing++;
      missing++;
    }
  }
  return { total: rows.length, missing, byProvider };
}
