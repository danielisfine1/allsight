// How numbers, rates, deltas and dates read everywhere in the UI
// (docs/planning/uiux/09-states-onboarding-a11y.md §10).

import type { IsoDate } from "./dates";

const LOCALE = "en-GB";
// "64 %": a narrow no-break space keeps the sign with its number.
const PCT = " %";

const whole = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat(LOCALE, { notation: "compact", maximumFractionDigits: 1 });

/** Counts: full in tables and tooltips; compact from 10,000 where asked (tiles). */
export function formatCount(value: number, options: { compact?: boolean } = {}): string {
  return options.compact && Math.abs(value) >= 10_000 ? compact.format(value) : whole.format(value);
}

/**
 * A ratio (0–1) as a percentage: one decimal below 10 %, none above. Sampled
 * rates never claim more precision than their interval supports: no decimals.
 */
export function formatPercent(ratio: number, options: { sampled?: boolean } = {}): string {
  const pct = ratio * 100;
  const digits = options.sampled || Math.abs(pct) >= 10 || pct === 0 ? 0 : 1;
  return `${pct.toFixed(digits)}${PCT}`;
}

/** A signed change: "+14 %" for counts, "+8 pp" for rates (percentage points). */
export function formatChange(value: number, kind: "pct" | "pp"): string {
  const amount = value * 100;
  const rounded = Math.abs(amount) >= 10 || kind === "pp" ? Math.round(amount) : Math.round(amount * 10) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  return `${sign}${Math.abs(rounded)}${kind === "pp" ? " pp" : PCT}`;
}

function dateOf(iso: IsoDate): Date {
  return new Date(`${iso}T12:00:00Z`);
}

const dayMonth = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", timeZone: "UTC" });
const dayMonthYear = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const weekdayDayMonth = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const monthYear = new Intl.DateTimeFormat(LOCALE, { month: "short", year: "numeric", timeZone: "UTC" });

/** "14 Oct"; with the year when asked or when it isn't the reference year. */
export function formatDate(iso: IsoDate, options: { year?: boolean; weekday?: boolean; referenceYear?: string } = {}): string {
  const needsYear = options.year || (options.referenceYear !== undefined && iso.slice(0, 4) !== options.referenceYear);
  if (options.weekday) return weekdayDayMonth.format(dateOf(iso));
  return (needsYear ? dayMonthYear : dayMonth).format(dateOf(iso));
}

export function formatMonth(iso: IsoDate): string {
  return monthYear.format(dateOf(iso));
}

/** "21 Sep – 18 Oct" (years added when the range crosses one). */
export function formatRange(from: IsoDate, to: IsoDate): string {
  if (from === to) return formatDate(from, { year: true });
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${formatDate(from, { year: !sameYear })} – ${formatDate(to, { year: true })}`;
}

/** "14 min ago", "3 h ago", "2 d ago". */
export function formatAgo(at: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** A time of day in a timezone: "14:02". */
export function formatTime(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(at));
}
