// Helpers every fixture generator shares: the context a request runs in, ages
// and weekdays in the site's calendar, the random draws, and whether a source
// had data on a day. Dates are offsets from the site's "today".

import { diffDays, toMs, type IsoDate } from "@/lib/dates";
import type { GapReason } from "../types";
import type { SiteProfile, SourceProfile, Step } from "./sites";

export type Ctx = { profile: SiteProfile; today: IsoDate; now: Date };

/** Mon … Sun: crawlers and people both visit less at weekends. */
export const WEEKDAY = [1.06, 1.09, 1.07, 1.04, 0.99, 0.87, 0.84];

export function age(ctx: Ctx, date: IsoDate): number {
  return diffDays(date, ctx.today);
}

export function weekday(date: IsoDate): number {
  return (new Date(toMs(date)).getUTCDay() + 6) % 7;
}

export function steps(ctx: Ctx, list: Step[] | undefined, date: IsoDate): number {
  return (list ?? []).reduce((f, s) => (age(ctx, date) <= s.at ? f * s.factor : f), 1);
}

/** Minutes since midnight in the site's timezone. */
export function minuteOfDay(ctx: Ctx, at: Date = ctx.now): number {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone: ctx.profile.site.timezone }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 12);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/** How much of today has passed in the site's timezone (today's bucket is partial). */
export function dayFraction(ctx: Ctx): number {
  return Math.max(0.05, minuteOfDay(ctx) / 1440);
}

/** The instant a local time on a site's date falls on (DST-correct to the minute). */
export function localInstant(ctx: Ctx, date: IsoDate, minutes: number): Date {
  const guess = new Date(`${date}T00:00:00Z`).getTime() + minutes * 60_000;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ctx.profile.site.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (shown - guess));
}

export function poisson(rnd: () => number, mean: number): number {
  if (mean <= 0) return 0;
  if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * (rnd() + rnd() + rnd() - 1.5) * 1.4));
  const limit = Math.exp(-mean);
  let k = 0;
  for (let p = rnd(); p > limit; p *= rnd()) k++;
  return k;
}

export function binomial(rnd: () => number, n: number, p: number): number {
  let k = 0;
  for (let i = 0; i < n; i++) if (rnd() < p) k++;
  return k;
}

/** Splits a whole number by weights so the parts add up to it (largest remainder). */
export function distribute(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((s, p) => s + p, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    parts[i]++;
    left--;
  }
  return parts;
}

export type Availability = { ok: true; partial: boolean } | { ok: false; reason: GapReason };

/** Whether a source has data for a day, and if it is still incomplete (open, or inside the source's restatement window). */
export function available(ctx: Ctx, src: SourceProfile | undefined, date: IsoDate): Availability {
  if (!src || src.status === "not_connected") return { ok: false, reason: "not_connected" };
  const a = age(ctx, date);
  if (src.historyFrom === undefined || a > src.historyFrom || src.status === "awaiting_first_data") return { ok: false, reason: "before_history" };
  const gap = src.gaps?.find((g) => a <= g.from && a >= g.to);
  if (gap) return { ok: false, reason: gap.reason };
  const lag = src.dataThroughLag ?? 0;
  if (a < lag) return { ok: false, reason: "source_delay" };
  const restating = src.restatementDays !== undefined && a < lag + src.restatementDays;
  return { ok: true, partial: a === 0 || restating };
}

/** An ISO timestamp `days` before today at a local hh:mm. */
export function at(ctx: Ctx, days: number, time: string): string {
  const [h, m] = time.split(":").map(Number);
  return localInstant(ctx, addDaysIso(ctx.today, -days), h * 60 + m).toISOString();
}

function addDaysIso(date: IsoDate, days: number): IsoDate {
  return new Date(toMs(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The site's local date of an instant. */
export function localDate(ctx: Ctx, iso: string): IsoDate {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ctx.profile.site.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}
