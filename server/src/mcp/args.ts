// Tool inputs the tools share: which site, which days, compared with what.
// A site is named by its host or its id; days are complete days in the
// site's timezone, ending yesterday unless the range says otherwise (D18:
// the default range is the last 28 complete days).

import * as z from "zod";
import { addDays, diffDays, isIsoDate, todayIn } from "../api/dates.ts";
import { invalid } from "../http.ts";
import { getSite } from "../routes/sites.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DAYS = 800;

export const siteArg = z.string().min(1).max(300).describe("The site: its host, such as example.com, or its id from list_sites.");

export const rangeArg = z
  .string()
  .max(40)
  .optional()
  .describe('Complete days in the site\'s timezone: "last_28_days" (the default), "last_7_days", "last_90_days" (any last_N_days up to 365), or "YYYY-MM-DD..YYYY-MM-DD".');

export const compareArg = z
  .enum(["none", "previous_period", "previous_year"])
  .optional()
  .describe('What to compare the range with: "previous_period" (the default: the same number of days just before), "previous_year" (52 weeks earlier, weekdays aligned) or "none".');

export type SiteContext = { id: string; host: string; timezone: string; today: string };

/** The site the user named, if they can see it; 404 (as a tool error) otherwise. */
export async function resolveSite(userId: string, site: string): Promise<SiteContext> {
  const input = site.trim();
  const body = UUID.test(input) ? { userId, siteId: input } : { userId, host: hostOf(input) };
  const { site: found } = await getSite(body);
  return { id: found.id, host: found.primaryHost, timezone: found.timezone, today: todayIn(found.timezone) };
}

/** "https://www.example.com/blog" and "example.com/blog" name example.com's site. */
function hostOf(input: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      return new URL(input).hostname;
    } catch {
      return input;
    }
  }
  return input.split(/[/?#]/)[0] ?? input;
}

export type DayRange = { from: string; to: string; days: number };

export function parseRange(range: string | undefined, today: string): DayRange {
  const value = range?.trim() || "last_28_days";
  const preset = /^last_(\d{1,3})_days$/.exec(value);
  if (preset) {
    const days = Number(preset[1]);
    if (days < 1 || days > 365) throw invalid("last_N_days takes 1 to 365 days.");
    return { from: addDays(today, -days), to: addDays(today, -1), days };
  }
  const [from, to] = value.split("..");
  if (!isIsoDate(from) || !isIsoDate(to)) {
    throw invalid('range must be "last_N_days" (such as last_28_days) or "YYYY-MM-DD..YYYY-MM-DD".');
  }
  if (from > to) throw invalid("range must start before it ends.");
  if (to > today) throw invalid(`range can't end after today (${today} in the site's timezone).`);
  const days = diffDays(from, to) + 1;
  if (days > MAX_DAYS) throw invalid(`range is limited to ${MAX_DAYS} days.`);
  return { from, to, days };
}
