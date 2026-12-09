"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Minus } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AGENCY, EXTRAS, FREE_HISTORY_DAYS, SITE_PLANS, TRIAL_DAYS, agencyMonthlyUsd, formatUsd, openBooks, runsPerMonth, sitePlan, type SitePlan } from "@/lib/plans";
import { cn } from "@/lib/utils";

// The home page's pricing: business plans or the agency workspace, the
// extras, and where a Starter plan's money goes. Prices come from lib/plans.ts.

function Feature({ children, off }: { children: React.ReactNode; off?: boolean }) {
  const Icon = off ? Minus : Check;
  return (
    <li className={cn("flex gap-2.5", off && "text-muted-foreground")}>
      <Icon className={cn("mt-1 size-4 flex-none", off ? "text-muted-foreground" : "text-accent-brand")} aria-hidden />
      <span>{children}</span>
    </li>
  );
}

function planFeatures(plan: SitePlan): { text: string; off?: boolean }[] {
  const sites = `${plan.sites} ${plan.sites === 1 ? "site" : "sites"}`;
  if (plan.id === "free")
    return [
      { text: sites },
      { text: "Crawlers, Pages, Readiness, Traffic, Decisions and Alerts" },
      { text: `${FREE_HISTORY_DAYS} days of history` },
      { text: "No prompts", off: true },
    ];
  const runs = runsPerMonth(plan.slots).toLocaleString("en-US");
  if (plan.id === "starter")
    return [
      { text: sites },
      { text: `${plan.slots} prompt slots: ${runs} runs a month on ChatGPT and Claude` },
      { text: "Full history, Explorer and CSV" },
      { text: "Allow or block crawlers through Cloudflare" },
    ];
  return [{ text: sites }, { text: `${plan.slots} prompt slots: ${runs} runs a month` }, { text: "Everything in Starter" }];
}

function PlanCard({ plan }: { plan: SitePlan }) {
  const featured = plan.id === "starter";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-[1_1_15rem] flex-col gap-5 rounded-2xl border bg-card p-6.5",
        featured && "border-accent-brand shadow-[0_0_0_1px_var(--accent-brand),0_20px_60px_rgba(82,191,185,0.10)]",
      )}
    >
      <div className="flex flex-col gap-1">
        <h3 className="text-lg font-semibold">{plan.name}</h3>
        <p className="flex items-baseline gap-1.5">
          <span className="font-mono text-[2.5rem] leading-tight font-medium tracking-[-0.03em]">{formatUsd(plan.priceUsd)}</span>
          <span className="text-base text-muted-foreground">{plan.priceUsd === 0 ? "forever" : "a month"}</span>
        </p>
        <p className="text-base text-muted-foreground">{plan.blurb}</p>
      </div>
      <Link
        href="/sign-up"
        className={cn(buttonVariants({ variant: featured ? "default" : "outline", size: "lg" }), "h-11 text-md", featured && "font-semibold")}
      >
        {plan.id === "free" ? "Install the collector" : `Start ${TRIAL_DAYS}-day trial`}
      </Link>
      <ul className="flex flex-col gap-2.5 text-md">
        {planFeatures(plan).map((f) => (
          <Feature key={f.text} off={f.off}>
            {f.text}
          </Feature>
        ))}
      </ul>
    </div>
  );
}

function AgencyPlan() {
  const [clients, setClients] = useState(5);
  const total = agencyMonthlyUsd(clients);
  return (
    <div className="flex flex-wrap gap-4">
      <div className="flex min-w-0 flex-[1_1_28rem] flex-col gap-5 rounded-2xl border border-accent-brand bg-card p-7.5 shadow-[0_0_0_1px_var(--accent-brand),0_20px_60px_rgba(82,191,185,0.10)]">
        <div className="flex flex-col gap-1">
          <h3 className="text-lg font-semibold">Agency workspace</h3>
          <p className="flex flex-wrap items-baseline gap-1.5">
            <span className="font-mono text-[2.5rem] leading-tight font-medium tracking-[-0.03em]">{formatUsd(AGENCY.workspaceUsd)}</span>
            <span className="text-base text-muted-foreground">a month, plus</span>
            <span className="font-mono text-[1.625rem] leading-tight font-medium tracking-[-0.02em]">{formatUsd(AGENCY.perClientUsd)}</span>
            <span className="text-base text-muted-foreground">per client</span>
          </p>
          <p className="text-base text-muted-foreground">Each client gets what a Starter plan has, and you get the agency tools on top.</p>
        </div>
        <Link href="/sign-up" className={cn(buttonVariants({ size: "lg" }), "h-11 self-start px-6 text-md font-semibold")}>
          Start {TRIAL_DAYS}-day trial
        </Link>
        <ul className="flex flex-col gap-2.5 text-md">
          <Feature>
            Each client: {AGENCY.sitesPerClient} site and {AGENCY.slotsPerClient} prompt slots, with its own spending limit
          </Feature>
          <Feature>A portfolio of every client and site</Feature>
          <Feature>Read-only logins for your clients</Feature>
          <Feature>Members, alerts and the MCP server</Feature>
          <Feature off>Coming later: reports with your brand and no AllSight mark</Feature>
        </ul>
      </div>
      <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-4.5 rounded-2xl bg-foreground p-7.5 text-background">
        <label htmlFor="agency-clients" className="flex items-baseline justify-between gap-3 text-md font-medium">
          <span>Your clients</span>
          <span className="font-mono">{clients === 1 ? "1 client" : `${clients} clients`}</span>
        </label>
        <input
          id="agency-clients"
          type="range"
          min={1}
          max={40}
          step={1}
          value={clients}
          onChange={(e) => setClients(Number(e.target.value))}
          className="h-11 w-full accent-[var(--accent-brand)]"
        />
        <div className="flex flex-col gap-0.5 border-t border-background/15 pt-4">
          <span className="text-base opacity-70">You pay AllSight</span>
          <span className="font-mono text-[2.25rem] leading-tight font-medium tracking-[-0.02em]">
            {formatUsd(total)}
            <span className="font-sans text-md font-normal tracking-normal opacity-70"> a month</span>
          </span>
        </div>
        <div className="flex flex-col gap-0.5 border-t border-background/15 pt-4">
          <span className="text-base opacity-70">If you bill each client $300 a month, you keep</span>
          <span className="font-mono text-[2.25rem] leading-tight font-medium tracking-[-0.02em]">
            {formatUsd(300 * clients - total)}
            <span className="font-sans text-md font-normal tracking-normal opacity-70"> a month</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function OpenBooks() {
  const starter = sitePlan("starter");
  const b = openBooks(starter);
  const parts = [
    { label: "AI runs", usd: b.aiRunsUsd, color: "var(--accent-brand)" },
    { label: "Servers", usd: b.serversUsd, color: "var(--chart-context)" },
    { label: "Card fees", usd: b.cardFeesUsd, color: "var(--chart-4)" },
    { label: "AllSight keeps", usd: b.keepsUsd, color: "var(--foreground)" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-10 gap-y-6 rounded-2xl border bg-card px-7 py-6.5">
      <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1.5">
        <span className="font-mono text-xs tracking-[0.08em] text-accent-brand uppercase">Open books</span>
        <h3 className="text-[1.375rem] font-semibold tracking-[-0.02em]">Where your {formatUsd(starter.priceUsd)} goes</h3>
        <p className="text-base text-muted-foreground">One Starter month, at the AI providers&apos; list prices. When their prices change, this changes too.</p>
      </div>
      <div className="flex min-w-0 flex-[2_1_28rem] flex-col gap-3.5">
        <div
          role="img"
          aria-label={`Of ${formatUsd(starter.priceUsd)}: ${parts.map((p) => `${p.label} ${formatUsd(p.usd, true)}`).join(", ")}.`}
          className="flex h-5 gap-[3px]"
        >
          {parts.map((p) => (
            <div key={p.label} className="rounded" style={{ width: `${(p.usd / starter.priceUsd) * 100}%`, background: p.color }} />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-5.5 gap-y-2 text-base text-ink-secondary">
          {parts.map((p) => (
            <span key={p.label} className="flex items-center gap-2">
              <span className="size-2.5 rounded-xs" style={{ background: p.color }} />
              {p.label} <span className={cn("font-mono text-foreground", p.label === "AllSight keeps" && "font-semibold")}>{formatUsd(p.usd, true)}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Pricing() {
  return (
    <div className="flex flex-col gap-10">
      <Tabs defaultValue="business" className="items-center gap-10">
        <TabsList className="h-auto rounded-xl border bg-card p-1">
          <TabsTrigger value="business" className="h-11 px-5 text-md">
            For businesses
          </TabsTrigger>
          <TabsTrigger value="agency" className="h-11 px-5 text-md">
            For agencies
          </TabsTrigger>
        </TabsList>
        <TabsContent value="business" className="w-full">
          <div className="flex flex-wrap gap-4">
            {SITE_PLANS.map((plan) => (
              <PlanCard key={plan.id} plan={plan} />
            ))}
          </div>
        </TabsContent>
        <TabsContent value="agency" className="w-full">
          <AgencyPlan />
        </TabsContent>
      </Tabs>
      <div className="flex flex-wrap gap-x-8 gap-y-4 border-t pt-6.5 text-md text-muted-foreground">
        <p className="min-w-0 flex-[1_1_14rem]">
          <strong className="font-semibold text-foreground">Extra prompt slot</strong>
          <br />
          {formatUsd(EXTRAS.slotUsd)} a month
        </p>
        <p className="min-w-0 flex-[1_1_14rem]">
          <strong className="font-semibold text-foreground">Extra site</strong>
          <br />
          {formatUsd(EXTRAS.siteUsd)} a month
        </p>
        <p className="min-w-0 flex-[1_1_14rem]">
          <strong className="font-semibold text-foreground">Extra usage</strong>
          <br />
          Prepaid from {formatUsd(EXTRAS.topUpMinUsd)}, at {EXTRAS.runCents}¢ a run. Nothing is charged unless you top up.
        </p>
      </div>
      <p className="-mt-4 max-w-[60em] text-base text-muted-foreground">
        A prompt slot is one prompt asked once a day on ChatGPT and Claude: 60 runs a month. A core prompt is asked three
        times a day for tighter ranges and uses 3 slots.
      </p>
      <OpenBooks />
    </div>
  );
}
