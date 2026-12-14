/**
 * Calendar-day arithmetic for read windows. "Today" is a business fact, not a
 * server-clock fact: an entry captured at 23:30 in Douala belongs to that day,
 * so the day boundary follows the workspace timezone — the same convention
 * `currentPeriodCode` uses for the month boundary.
 */

const MS_PER_DAY = 86_400_000;

/**
 * An ISO 8601 year: four digits, zero-padded ("0999"), or the expanded
 * "+010000" form past 9999. Intl writes "999" and "10000", which no ISO
 * reader accepts (#796, N8).
 */
export function isoYear(year: string | number): string {
  const value = Number(year);
  return value > 9999 ? `+${String(value).padStart(6, "0")}` : String(value).padStart(4, "0");
}

/** 'YYYY-MM-DD' of the current instant in the workspace timezone. */
export function currentBusinessDate(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) throw new Error(`unresolvable timezone: ${timezone}`);
  return `${isoYear(year)}-${month}-${day}`;
}

/**
 * Shifts an ISO date by whole days. The math runs in UTC on purpose: a plain
 * date has no zone, and UTC has no DST, so "one day later" is never 23 or 25
 * hours the way it would be in a local-time Date.
 */
export function addDays(isoDate: string, delta: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`not an ISO date: ${isoDate}`);
  }
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999.
  const start = new Date(0);
  start.setUTCFullYear(year, month - 1, day);
  return isoDateOf(new Date(start.getTime() + delta * MS_PER_DAY));
}

/**
 * A Date's UTC calendar date as YYYY-MM-DD, with the year padded to four
 * digits. `toISOString` writes year 10000 as "+010000", which sliced to ten
 * characters is not a date (found by the API fuzzer: `to=9999-12-31` crashed).
 */
export function isoDateOf(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${month}-${day}`;
}

/** The `days` calendar dates ending at `endDate`, ascending. */
export function dayWindow(endDate: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => addDays(endDate, i - days + 1));
}

/** The Monday-to-Sunday week holding `isoDate`, as two ISO dates. */
export function isoWeek(isoDate: string): { from: string; to: string } {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`not an ISO date: ${isoDate}`);
  }
  // getUTCDay: Sunday 0 … Saturday 6; Monday starts the week.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  const from = addDays(isoDate, -sinceMonday);
  return { from, to: addDays(from, 6) };
}
