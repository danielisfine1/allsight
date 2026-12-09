// Calendar dates as ISO strings ("2026-10-19"), in a site's own timezone.
// The arithmetic runs in UTC so a date never shifts by a day.

export type IsoDate = string;
export type Grain = "day" | "week" | "month";

const DAY_MS = 86_400_000;

export function toMs(date: IsoDate): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function fromMs(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromMs(toMs(date) + days * DAY_MS);
}

/** Days from a to b (b − a). */
export function diffDays(a: IsoDate, b: IsoDate): number {
  return Math.round((toMs(b) - toMs(a)) / DAY_MS);
}

export function addMonths(date: IsoDate, months: number): IsoDate {
  const d = new Date(toMs(date));
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fromMs(d.getTime());
}

/** Monday of the date's week. */
export function startOfWeek(date: IsoDate): IsoDate {
  const weekday = (new Date(toMs(date)).getUTCDay() + 6) % 7;
  return addDays(date, -weekday);
}

export function startOfMonth(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

export function startOfQuarter(date: IsoDate): IsoDate {
  const month = Number(date.slice(5, 7));
  const first = month - ((month - 1) % 3);
  return `${date.slice(0, 4)}-${String(first).padStart(2, "0")}-01`;
}

export function startOfYear(date: IsoDate): IsoDate {
  return `${date.slice(0, 4)}-01-01`;
}

/** Today's date in a timezone (e.g. a site's "Europe/Madrid"). */
export function todayIn(timeZone: string, now = new Date()): IsoDate {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && fromMs(toMs(value)) === value;
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a > b ? a : b;
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate {
  return a < b ? a : b;
}

export function startOfBucket(date: IsoDate, grain: Grain): IsoDate {
  if (grain === "week") return startOfWeek(date);
  if (grain === "month") return startOfMonth(date);
  return date;
}

export function nextBucket(start: IsoDate, grain: Grain): IsoDate {
  if (grain === "week") return addDays(start, 7);
  if (grain === "month") return addMonths(start, 1);
  return addDays(start, 1);
}

/**
 * The buckets that cover from..to (inclusive), each clipped to the range: a
 * 28-day range starting on a Thursday has a short first week.
 */
export function bucketsOf(from: IsoDate, to: IsoDate, grain: Grain): { start: IsoDate; from: IsoDate; to: IsoDate }[] {
  const buckets: { start: IsoDate; from: IsoDate; to: IsoDate }[] = [];
  for (let start = startOfBucket(from, grain); start <= to; start = nextBucket(start, grain)) {
    buckets.push({ start, from: maxDate(start, from), to: minDate(addDays(nextBucket(start, grain), -1), to) });
  }
  return buckets;
}

/** The instant a local date and hh:mm fall on in a timezone (to the minute, across DST). */
export function instantIn(date: IsoDate, time: string, timeZone: string): Date {
  const [h, m] = time.split(":").map(Number);
  const guess = toMs(date) + (h * 60 + m) * 60_000;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (shown - guess));
}

/** A local hh:mm for an instant in a timezone. */
export function timeIn(at: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(at));
}
