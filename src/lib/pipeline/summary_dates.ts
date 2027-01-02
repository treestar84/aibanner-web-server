// The number check ignores integers up to 31. Compare calendar days separately:
// "2" and "14" in unrelated facts do not establish a February 14 release.
const months = [
  "jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "jun(?:e)?",
  "jul(?:y)?", "aug(?:ust)?", "sep(?:t(?:ember)?)?", "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?",
];
const month = `(${months.join("|")})\\.?`;
const day = "(\\d{1,2})(?:st|nd|rd|th)?";
const year = "(?:(?:,\\s*|\\s+)((?:19|20)\\d{2}))?";
const monthFirst = new RegExp(`\\b${month}\\s+${day}${year}\\b`, "gi");
const dayFirst = new RegExp(`\\b${day}\\s+${month}${year}\\b`, "gi");
const korean = /(?<!\d)(?:((?:19|20)\d{2})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
const numeric = /(?<![\w.])((?:19|20)\d{2})([-./])(\d{1,2})\2(\d{1,2})(?!\d|\.\d)/g;

function monthIndex(name: string) {
  const short = name.slice(0, 3).toLowerCase();
  return months.findIndex(pattern => pattern.startsWith(short)) + 1;
}

function calendarDays(text: string) {
  const days: number[] = [];
  const add = (y: string, m: number, d: string) => {
    const day = Number(d);
    const limit = new Date(Date.UTC(Number(y || 2000), m, 0)).getUTCDate();
    days.push(m >= 1 && m <= 12 && day >= 1 && day <= limit
      ? Number(y || 0) * 10000 + m * 100 + day : -1);
  };
  const normalized = text.normalize("NFKC");
  for (const [, y, m, d] of normalized.matchAll(korean)) add(y, Number(m), d);
  for (const [, y, , m, d] of normalized.matchAll(numeric)) add(y, Number(m), d);
  for (const [, m, d, y] of normalized.matchAll(monthFirst)) add(y, monthIndex(m), d);
  for (const [, d, m, y] of normalized.matchAll(dayFirst)) add(y, monthIndex(m), d);
  return days;
}

/** A necessary evidence check. The editor still has to connect the day to the right event. */
export function summaryDatesSupported(ko: string, en: string, sourceText: string): boolean {
  const claimed = [...calendarDays(ko), ...calendarDays(en)];
  if (!claimed.length) return true;
  const sourceDays = new Set<number>();
  for (const value of calendarDays(sourceText)) {
    if (value <= 0) continue;
    sourceDays.add(value);
    sourceDays.add(value % 10000); // A summary can omit the year, but never supply a missing one.
  }
  return claimed.every(value => sourceDays.has(value));
}
