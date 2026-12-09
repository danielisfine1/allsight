// The page's view state lives in the URL (docs/planning/uiux/03 §6.3–§6.4):
// shareable, bookmarkable, and Back undoes a change. The server page parses it
// for the first render; the client controls write it. Defaults are left out
// of the URL so links stay short.

import {
  addDays,
  addMonths,
  diffDays,
  isIsoDate,
  minDate,
  startOfMonth,
  startOfQuarter,
  startOfYear,
  type IsoDate,
} from "./dates";
import { formatRange } from "./format";
import type { Filter, FilterDimension, MetricId, PlatformId } from "./data/types";

export const RANGE_PRESETS = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "7d", label: "Last 7 days" },
  { id: "28d", label: "Last 28 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "6m", label: "Last 6 months" },
  { id: "12m", label: "Last 12 months" },
  { id: "mtd", label: "Month to date" },
  { id: "lm", label: "Last month" },
  { id: "qtd", label: "Quarter to date" },
  { id: "ytd", label: "Year to date" },
  { id: "all", label: "All history" },
] as const;

export type RangePreset = (typeof RANGE_PRESETS)[number]["id"];
export type RangeParam = { preset: RangePreset } | { from: IsoDate; to: IsoDate };
export type CompareParam = "off" | "prev" | "yoy" | { from: IsoDate; to: IsoDate };
export type GrainParam = "auto" | "day" | "week" | "month";

export const TREND_METRICS = ["crawler_requests", "mention_rate", "citation_rate", "ai_referral_sessions"] as const satisfies readonly MetricId[];
export type TrendMetric = (typeof TREND_METRICS)[number];

/** Annotation layers: decisions, auto-detected, external, data gaps (always drawn), prompt edits. */
export const ANNOTATION_LAYERS = ["d", "a", "x", "g", "p"] as const;
export type AnnotationLayer = (typeof ANNOTATION_LAYERS)[number];

export type ViewState = {
  range: RangeParam;
  cmp: CompareParam;
  today: boolean;
  /** The URL said `today=1` or `today=0`; otherwise `withAutoToday` may decide. */
  todayExplicit?: boolean;
  filters: Filter[];
  m: TrendMetric;
  grain: GrainParam;
  ann: AnnotationLayer[];
};

export const DEFAULT_STATE: ViewState = {
  range: { preset: "28d" },
  // The Overview compares with the previous period by default (W2 shows deltas);
  // `cmp=off` turns it off. 03 §6.4 says "absent = off": deviation, see handoff.
  cmp: "prev",
  today: false,
  filters: [],
  m: "crawler_requests",
  grain: "auto",
  ann: [...ANNOTATION_LAYERS],
};

export const FILTER_KEYS: FilterDimension[] = ["platform", "folder", "country", "device"];
/** Filters that mean nothing on another site (03 §2: switching site drops them). */
const SITE_SPECIFIC: FilterDimension[] = ["folder"];

const PLATFORM_IDS: PlatformId[] = [
  "openai", "google", "anthropic", "perplexity", "microsoft", "meta", "apple", "bytedance",
  "amazon", "xai", "mistral", "deepseek", "common_crawl",
];

const VALID: Record<FilterDimension, (value: string) => boolean> = {
  platform: (v) => (PLATFORM_IDS as string[]).includes(v),
  folder: (v) => /^\/[\w\-./]*$/.test(v),
  country: (v) => /^[a-z]{2}$/.test(v),
  device: (v) => ["desktop", "mobile", "tablet"].includes(v),
};

type ParamInput = URLSearchParams | Record<string, string | string[] | undefined>;

function reader(input: ParamInput): (key: string) => string | null {
  if (input instanceof URLSearchParams) return (key) => input.get(key);
  return (key) => {
    const value = input[key];
    return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
  };
}

function parseSpan(value: string): { from: IsoDate; to: IsoDate } | null {
  const [from, to] = value.split("..");
  if (!from || !to || !isIsoDate(from) || !isIsoDate(to) || from > to) return null;
  return { from, to };
}

export function parseViewState(input: ParamInput): ViewState {
  const get = reader(input);
  const state: ViewState = { ...DEFAULT_STATE, filters: [], ann: [...DEFAULT_STATE.ann] };

  const range = get("range");
  if (range) {
    const preset = RANGE_PRESETS.find((p) => p.id === range);
    const span = parseSpan(range);
    if (preset) state.range = { preset: preset.id };
    else if (span) state.range = span;
  }

  const cmp = get("cmp");
  if (cmp === "off" || cmp === "prev" || cmp === "yoy") state.cmp = cmp;
  else if (cmp && parseSpan(cmp)) state.cmp = parseSpan(cmp)!;

  state.today = get("today") === "1";
  if (get("today") === "1" || get("today") === "0") state.todayExplicit = true;

  for (const dim of FILTER_KEYS) {
    const raw = get(dim);
    if (!raw) continue;
    const negated = raw.startsWith("!");
    // Paths keep their case (url_norm@1); folders always end in a slash.
    const normalise = (v: string) => (dim === "folder" ? v.replace(/\/?$/, "/") : v.toLowerCase());
    const parts = (negated ? raw.slice(1) : raw).split(",").map((v) => v.trim()).filter(Boolean);
    const values = [...new Set(parts.map(normalise))].filter((v) => VALID[dim](v));
    if (values.length) state.filters.push({ dim, op: negated ? "not_in" : "in", values });
  }

  const m = get("m");
  if (m && (TREND_METRICS as readonly string[]).includes(m)) state.m = m as TrendMetric;

  const grain = get("grain");
  if (grain === "day" || grain === "week" || grain === "month" || grain === "auto") state.grain = grain;

  const ann = get("ann");
  if (ann !== null) {
    const layers = ann.split(",").filter((l): l is AnnotationLayer => (ANNOTATION_LAYERS as readonly string[]).includes(l));
    // Data gaps can't be hidden: a gap is part of the truth (07 §1).
    state.ann = [...new Set<AnnotationLayer>([...layers, "g"])];
  }

  return state;
}

function spanParam(span: { from: IsoDate; to: IsoDate }): string {
  return `${span.from}..${span.to}`;
}

/** A site's data is this young (days since its earliest history) when today is included by default. */
export const AUTO_TODAY_DAYS = 7;

/**
 * Complete days only (D18), except while a site's data is under a week old
 * (D27): then nearly everything is today, so the range includes today unless
 * the URL says otherwise. `earliest` is the oldest history any source has.
 */
export function withAutoToday(state: ViewState, today: string, earliest: string | undefined): ViewState {
  if (state.todayExplicit) return state;
  const young = !earliest || (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${earliest}T00:00:00Z`)) / 86_400_000 < AUTO_TODAY_DAYS;
  return young ? { ...state, today: true } : state;
}

/** The query string for a state, leaving out every default. */
export function toSearchParams(state: ViewState): URLSearchParams {
  const params = new URLSearchParams();
  const range = "preset" in state.range ? state.range.preset : spanParam(state.range);
  if (range !== "28d") params.set("range", range);
  const cmp = typeof state.cmp === "string" ? state.cmp : spanParam(state.cmp);
  if (cmp !== "prev") params.set("cmp", cmp);
  if (state.today) params.set("today", "1");
  else if (state.todayExplicit) params.set("today", "0");
  for (const filter of state.filters) {
    params.set(filter.dim, `${filter.op === "not_in" ? "!" : ""}${filter.values.join(",")}`);
  }
  if (state.m !== DEFAULT_STATE.m) params.set("m", state.m);
  if (state.grain !== "auto") params.set("grain", state.grain);
  const ann = ANNOTATION_LAYERS.filter((l) => state.ann.includes(l));
  if (ann.length !== ANNOTATION_LAYERS.length) params.set("ann", ann.join(","));
  return params;
}

const OWN_KEYS = ["range", "cmp", "today", ...FILTER_KEYS, "m", "grain", "ann"];

/**
 * The href for the current page with part of the state changed. Params this
 * module doesn't own (a future drawer, a sort) are kept.
 */
export function hrefWith(pathname: string, current: URLSearchParams, patch: Partial<ViewState>): string {
  const next = toSearchParams({ ...parseViewState(current), ...patch });
  for (const [key, value] of current) {
    if (!OWN_KEYS.includes(key)) next.append(key, value);
  }
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * The site context a link carries to another page (03 §6.3): range, compare and
 * the cross-section filters. To another site, the site-specific filters drop.
 */
export function carriedQuery(current: URLSearchParams, options: { otherSite?: boolean } = {}): string {
  const state = parseViewState(current);
  const carried = toSearchParams({
    ...DEFAULT_STATE,
    range: state.range,
    cmp: state.cmp,
    today: state.today,
    filters: options.otherSite ? state.filters.filter((f) => !SITE_SPECIFIC.includes(f.dim)) : state.filters,
  });
  const query = carried.toString();
  return query ? `?${query}` : "";
}

export type ResolvedRange = { from: IsoDate; to: IsoDate; includesToday: boolean; days: number };

/** The concrete dates a range means on a site whose local date is `today`. */
export function resolveRange(state: Pick<ViewState, "range" | "today">, today: IsoDate, historyFrom?: IsoDate): ResolvedRange {
  const yesterday = addDays(today, -1);
  const end = state.today ? today : yesterday;
  let from: IsoDate;
  let to: IsoDate = end;

  if (!("preset" in state.range)) {
    from = minDate(state.range.from, today);
    to = minDate(state.range.to, today);
  } else {
    const lastDays = (n: number) => addDays(end, -(n - 1));
    switch (state.range.preset) {
      case "today":
        from = to = today;
        break;
      case "yesterday":
        from = to = yesterday;
        break;
      case "7d":
        from = lastDays(7);
        break;
      case "28d":
        from = lastDays(28);
        break;
      case "90d":
        from = lastDays(90);
        break;
      case "6m":
        from = addDays(addMonths(end, -6), 1);
        break;
      case "12m":
        from = addDays(addMonths(end, -12), 1);
        break;
      case "mtd":
        from = startOfMonth(today);
        break;
      case "lm":
        from = startOfMonth(addMonths(today, -1));
        to = addDays(startOfMonth(today), -1);
        break;
      case "qtd":
        from = startOfQuarter(today);
        break;
      case "ytd":
        from = startOfYear(today);
        break;
      case "all":
        from = historyFrom ?? addDays(addMonths(end, -12), 1);
        break;
    }
    // "Month to date" on the 1st has no complete day yet: show today, partial.
    if (from > to) to = today;
  }

  return { from, to, includesToday: to === today, days: diffDays(from, to) + 1 };
}

/** The comparison period, or null when compare is off. */
export function resolveCompare(cmp: CompareParam, range: ResolvedRange): { from: IsoDate; to: IsoDate; mode: "previous_period" | "previous_year" | "custom" } | null {
  if (cmp === "off") return null;
  if (cmp === "prev") return { from: addDays(range.from, -range.days), to: addDays(range.from, -1), mode: "previous_period" };
  // Same period last year, weekday-aligned: 52 weeks back.
  if (cmp === "yoy") return { from: addDays(range.from, -364), to: addDays(range.to, -364), mode: "previous_year" };
  return { ...cmp, mode: "custom" };
}

/** Grain for `auto` (05 §5.1): day up to 120 days, week up to 18 months, then month. */
export function resolveGrain(grain: GrainParam, range: ResolvedRange): "day" | "week" | "month" {
  if (grain !== "auto") return grain;
  if (range.days <= 120) return "day";
  if (range.days <= 548) return "week";
  return "month";
}

export function rangeLabel(range: RangeParam, resolved?: ResolvedRange): string {
  if ("preset" in range) return RANGE_PRESETS.find((p) => p.id === range.preset)!.label;
  return formatRange(resolved?.from ?? range.from, resolved?.to ?? range.to);
}

export function compareLabel(cmp: CompareParam): string {
  if (cmp === "off") return "No comparison";
  if (cmp === "prev") return "vs previous period";
  if (cmp === "yoy") return "vs same period last year";
  return `vs ${formatRange(cmp.from, cmp.to)}`;
}
