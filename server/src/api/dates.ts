// Calendar dates as ISO strings ("2026-10-19"), the same arithmetic as the
// web app's lib/dates.ts, so a bucket starts on the same day on both sides of
// the wire. (The server can't import lib/: the root package isn't an ES
// module.) The arithmetic runs in UTC so a date never shifts by a day.

export type IsoDate = string;
export type Grain = "day" | "week" | "month";

const DAY_MS = 86_400_000;

export const toMs = (date: IsoDate) => Date.parse(`${date}T00:00:00Z`);
export const fromMs = (ms: number): IsoDate => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: IsoDate, days: number): IsoDate => fromMs(toMs(date) + days * DAY_MS);

/** Days from a to b (b − a). */
export const diffDays = (a: IsoDate, b: IsoDate) => Math.round((toMs(b) - toMs(a)) / DAY_MS);

export function isIsoDate(value: unknown): value is IsoDate {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && fromMs(toMs(value)) === value;
}

function addMonths(date: IsoDate, months: number): IsoDate {
  const d = new Date(toMs(date));
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fromMs(d.getTime());
}

/** Today's date in a timezone (a site's "Europe/Madrid"). */
export function todayIn(timeZone: string, now = new Date()): IsoDate {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function startOfBucket(date: IsoDate, grain: Grain): IsoDate {
  if (grain === "week") return addDays(date, -((new Date(toMs(date)).getUTCDay() + 6) % 7));
  if (grain === "month") return `${date.slice(0, 7)}-01`;
  return date;
}

export function nextBucket(start: IsoDate, grain: Grain): IsoDate {
  if (grain === "week") return addDays(start, 7);
  if (grain === "month") return addMonths(start, 1);
  return addDays(start, 1);
}

/** The buckets that cover from..to (inclusive), each clipped to the range (a 28-day range from a Thursday has a short first week). */
export function bucketsOf(from: IsoDate, to: IsoDate, grain: Grain): Array<{ start: IsoDate; from: IsoDate; to: IsoDate }> {
  const buckets: Array<{ start: IsoDate; from: IsoDate; to: IsoDate }> = [];
  for (let start = startOfBucket(from, grain); start <= to; start = nextBucket(start, grain)) {
    const end = addDays(nextBucket(start, grain), -1);
    buckets.push({ start, from: start > from ? start : from, to: end < to ? end : to });
  }
  return buckets;
}

/** Every day from..to inclusive. */
export function daysOf(from: IsoDate, to: IsoDate): IsoDate[] {
  const days: IsoDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}
