// The plans allsight.io sells (D29), shown on the billing page when a billing
// service is connected (BILLING_URL). Self-hosted copies show none of this.
//
// AI costs are measured: the providers' list prices (checked 2026-12-02)
// applied to real runs' token and search use (ChatGPT over 500 production
// runs, $0.0267 a run; Claude Haiku $0.0134), plus a 20% margin of safety.
// The server cost per site is an estimate from today's one VPS. The card fee
// is Onvo's: 3.9% + $0.35 a charge.

/** One prompt asked once a day on ChatGPT and Claude, for 30 days. */
export const RUNS_PER_SLOT = 60;

export const COSTS = {
  /** 60 runs × $0.0200 (the two engines' measured average) × 1.2 safety. */
  slotUsd: 1.44,
  /** Servers and storage, allocated per site (estimate). */
  siteUsd: 1,
  cardPercent: 0.039,
  cardFixedUsd: 0.35,
  pricesDated: "2026-12-02",
} as const;

export type SitePlanId = "free" | "starter" | "growth" | "scale";

export type SitePlan = {
  id: SitePlanId;
  name: string;
  priceUsd: number;
  sites: number;
  slots: number;
  blurb: string;
};

export const SITE_PLANS: readonly SitePlan[] = [
  { id: "free", name: "Free", priceUsd: 0, sites: 1, slots: 0, blurb: "The collector and every measurement screen." },
  { id: "starter", name: "Starter", priceUsd: 99, sites: 1, slots: 12, blurb: "One site, tracked properly." },
  { id: "growth", name: "Growth", priceUsd: 249, sites: 3, slots: 36, blurb: "A business with a few sites." },
  { id: "scale", name: "Scale", priceUsd: 599, sites: 10, slots: 100, blurb: "Many sites under one brand." },
];

/** An agency pays for the workspace, plus what a Starter plan has for each client. */
export const AGENCY = { workspaceUsd: 149, perClientUsd: 69, sitesPerClient: 1, slotsPerClient: 12 } as const;

export const EXTRAS = {
  slotUsd: 5,
  siteUsd: 25,
  /** Extra usage is prepaid: top-ups from this amount, drawn down per run. */
  topUpMinUsd: 20,
  runCents: 6,
} as const;

export const TRIAL_DAYS = 7;
export const FREE_HISTORY_DAYS = 30;

export function sitePlan(id: SitePlanId): SitePlan {
  const plan = SITE_PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan ${id}`);
  return plan;
}

export function runsPerMonth(slots: number): number {
  return slots * RUNS_PER_SLOT;
}

export function agencyMonthlyUsd(clients: number): number {
  return AGENCY.workspaceUsd + AGENCY.perClientUsd * Math.max(0, Math.floor(clients));
}

export type OpenBooks = { aiRunsUsd: number; serversUsd: number; cardFeesUsd: number; keepsUsd: number };

/**
 * Where one month of a plan's price goes, in dollars rounded to cents. The
 * parts always add up to the price: what AllSight keeps is the remainder.
 */
export function openBooks(plan: SitePlan): OpenBooks {
  const cents = (usd: number) => Math.round(usd * 100);
  const price = cents(plan.priceUsd);
  const aiRuns = cents(plan.slots * COSTS.slotUsd);
  const servers = cents(plan.sites * COSTS.siteUsd);
  const cardFees = price === 0 ? 0 : cents(plan.priceUsd * COSTS.cardPercent + COSTS.cardFixedUsd);
  return {
    aiRunsUsd: aiRuns / 100,
    serversUsd: servers / 100,
    cardFeesUsd: cardFees / 100,
    keepsUsd: (price - aiRuns - servers - cardFees) / 100,
  };
}

export function formatUsd(usd: number, cents = false): string {
  return usd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
}
