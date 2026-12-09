import { Bot, Check, Flag, ListChecks, MessageSquareText, ShieldCheck, SquareTerminal, TriangleAlert, X, ArrowRightToLine } from "lucide-react";
import { cn } from "@/lib/utils";

// The home page's feature grid: one card per part of the product, each with a
// small drawing of the real screen. Every number is example data.

function Card({ icon: Icon, title, children, visual, wide }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode; visual: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-6 overflow-hidden rounded-2xl border bg-card p-7 transition-colors hover:border-border-strong", wide && "lg:col-span-2")}>
      <div className="flex max-w-[34em] flex-col gap-2">
        <Icon className="size-6 text-accent-brand" />
        <h3 className="text-xl font-semibold tracking-[-0.015em]">{title}</h3>
        <p className="text-md text-muted-foreground">{children}</p>
      </div>
      <div className="mt-auto">{visual}</div>
    </div>
  );
}

const CRAWLS = [
  { crawler: "GPTBot", page: "/pricing", status: 200, check: "verified" },
  { crawler: "ClaudeBot", page: "/", status: 403, check: "verified" },
  { crawler: "PerplexityBot", page: "/blog/ai-crawlers", status: 200, check: "verified" },
  { crawler: "ChatGPT-User", page: "/about", status: 200, check: "verified" },
];

function CrawlTable() {
  return (
    <div className="overflow-x-auto rounded-xl border bg-background">
      <div className="min-w-[32rem] font-mono text-sm">
        <div className="flex gap-3 border-b px-4 py-2.5 text-xs tracking-[0.06em] text-muted-foreground uppercase">
          <span className="w-36 flex-none">Crawler</span>
          <span className="flex-1">Page</span>
          <span className="w-14 flex-none">Status</span>
          <span className="w-36 flex-none">Check</span>
        </div>
        {CRAWLS.map((r) => (
          <div key={r.crawler} className="flex gap-3 border-b px-4 py-2.5">
            <span className="w-36 flex-none">{r.crawler}</span>
            <span className="flex-1 text-ink-secondary">{r.page}</span>
            <span className={cn("w-14 flex-none", r.status === 200 ? "text-delta-good" : "text-delta-bad")}>{r.status}</span>
            <span className="w-36 flex-none text-delta-good">{r.check}</span>
          </div>
        ))}
        <div className="flex gap-3 px-4 py-2.5 text-muted-foreground">
          <span className="w-36 flex-none line-through">GPTBot</span>
          <span className="flex-1">/wp-login.php</span>
          <span className="w-14 flex-none">404</span>
          <span className="w-36 flex-none text-delta-bad">spoofed · left out</span>
        </div>
      </div>
    </div>
  );
}

const ENGINES = [
  { name: "ChatGPT", mentions: 8 },
  { name: "Claude", mentions: 7 },
  { name: "Perplexity", mentions: 6 },
];

function RunStrip() {
  return (
    <div className="flex flex-col gap-2.5">
      {ENGINES.map((e) => (
        <div key={e.name} className="flex items-center gap-2.5">
          <span className="w-20 flex-none text-sm text-ink-secondary">{e.name}</span>
          <span className="flex flex-1 gap-1" role="img" aria-label={`${e.name}: ${e.mentions} of 10 runs mention you`}>
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i} className={cn("h-4.5 flex-1 rounded", i < e.mentions ? "bg-accent-brand" : "border-[1.5px] border-border-strong")} />
            ))}
          </span>
          <span className="w-10 flex-none text-right font-mono text-xs text-muted-foreground">{e.mentions}/10</span>
        </div>
      ))}
      <p className="mt-1 font-mono text-xs text-muted-foreground">7 of 10 answers name you · ±18 points · sampled</p>
    </div>
  );
}

const CHECKS: { state: "pass" | "warn" | "fail"; text: React.ReactNode }[] = [
  { state: "pass", text: "robots.txt parses cleanly" },
  { state: "pass", text: "Sitemap found, sampled pages return 200" },
  { state: "warn", text: <>llms.txt missing <span className="text-muted-foreground">(optional)</span></> },
  { state: "fail", text: "Allows ClaudeBot, but 59% of its requests got 403" },
];

function Checklist() {
  return (
    <ul className="flex flex-col gap-2.5 text-base">
      {CHECKS.map((c, i) => {
        const Icon = c.state === "pass" ? Check : c.state === "warn" ? TriangleAlert : X;
        const label = c.state === "pass" ? "Pass" : c.state === "warn" ? "Warning" : "Fail";
        return (
          <li key={i} className="flex items-start gap-2.5">
            <Icon
              aria-label={label}
              className={cn("mt-0.5 size-4 flex-none", c.state === "pass" ? "text-delta-good" : c.state === "warn" ? "text-status-warning" : "text-delta-bad")}
            />
            <span>{c.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

const REFERRALS = [
  { name: "ChatGPT", visits: 31, color: "var(--chart-1)" },
  { name: "Perplexity", visits: 9, color: "var(--chart-4)" },
  { name: "Claude", visits: 4, color: "var(--chart-3)" },
  { name: "Gemini", visits: 2, color: "var(--chart-2)" },
];

function ReferralBars() {
  return (
    <div className="flex flex-col gap-2.5 text-sm">
      {REFERRALS.map((r) => (
        <div key={r.name} className="flex items-center gap-2.5">
          <span className="w-20 flex-none text-ink-secondary">{r.name}</span>
          <span className="h-2.5 flex-1 rounded-sm bg-muted">
            <span className="block h-full rounded-sm" style={{ width: `${(r.visits / 31) * 100}%`, background: r.color }} />
          </span>
          <span className="w-7 flex-none text-right font-mono">{r.visits}</span>
        </div>
      ))}
      <p className="mt-1 font-mono text-xs text-muted-foreground">46 visits · measured · tag</p>
    </div>
  );
}

function CrawlerSwitches() {
  const rows = [
    { name: "GPTBot", allow: true },
    { name: "ClaudeBot", allow: true },
    { name: "CCBot", allow: false },
  ];
  return (
    <div className="flex flex-col gap-2 text-base">
      {rows.map((r) => (
        <div key={r.name} className="flex items-center justify-between gap-2.5 rounded-lg border bg-background px-3 py-2">
          <span>{r.name}</span>
          <span className="flex overflow-hidden rounded-md border border-border-strong text-sm" aria-label={r.allow ? "Allowed" : "Blocked"}>
            <span className={cn("px-2.5 py-0.5", r.allow ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground")}>Allow</span>
            <span className={cn("px-2.5 py-0.5", !r.allow ? "bg-foreground font-semibold text-background" : "text-muted-foreground")}>Block</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function DecisionChart() {
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-background p-4.5">
      <svg viewBox="0 0 600 120" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label="Example chart: the share of answers that mention the site rises after two logged changes, while prompts the changes didn't touch stay flat.">
        <line x1="0" y1="110" x2="600" y2="110" stroke="var(--chart-axis)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <line x1="0" y1="60" x2="600" y2="60" stroke="var(--chart-grid)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <line x1="210" y1="8" x2="210" y2="110" stroke="var(--accent-brand)" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <line x1="420" y1="8" x2="420" y2="110" stroke="var(--accent-brand)" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <polyline fill="none" stroke="var(--chart-context)" strokeWidth="2" strokeDasharray="2 5" strokeLinecap="round" vectorEffect="non-scaling-stroke" points="0,96 100,95 200,96 300,95 400,96 500,95 600,96" />
        <polyline fill="none" stroke="var(--foreground)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" points="0,92 50,90 100,93 150,89 200,91 250,80 300,74 350,70 400,68 450,52 500,46 550,44 600,40" />
      </svg>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5 font-mono text-xs">
        <span className="text-accent-brand">◆ Added FAQ schema to /pricing</span>
        <span className="text-accent-brand">◆ Allowed ClaudeBot</span>
        <span className="text-muted-foreground">··· prompts the changes didn&apos;t touch</span>
      </div>
      <p className="border-t pt-3 text-base text-ink-secondary">
        <span className="mr-2 rounded-full border border-border-strong px-2 py-px font-mono text-xs text-muted-foreground">correlation</span>
        Mentions rose after these changes; prompts they didn&apos;t touch stayed flat. Correlation, not proof.
      </p>
    </div>
  );
}

function McpChat() {
  return (
    <div className="flex flex-col gap-2.5 text-base">
      <div className="max-w-[90%] self-end rounded-xl rounded-br-sm bg-muted px-3.5 py-2.5">Which pages did ClaudeBot fail to fetch this week?</div>
      <div className="flex max-w-[94%] flex-col gap-1 self-start rounded-xl rounded-bl-sm border bg-background px-3.5 py-2.5">
        <span>Three pages, all answered 403 by your host: /, /pricing and /about.</span>
        <span className="font-mono text-xs text-muted-foreground">measured · server logs · via AllSight MCP</span>
      </div>
    </div>
  );
}

export function PlatformGrid() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card icon={Bot} title="Crawlers, from your own server" visual={<CrawlTable />} wide>
        Every AI crawler on every page, with the status code it got, from your site&apos;s own logs. Spoofed crawlers are checked
        against their owners&apos; published addresses and kept out.
      </Card>
      <Card icon={MessageSquareText} title="Prompts, with ranges" visual={<RunStrip />}>
        Asked through each assistant&apos;s official API, up to three times a day. Every rate comes with its range, so you know when
        a change is real.
      </Card>
      <Card icon={ListChecks} title="AI Readiness, daily" visual={<Checklist />}>
        robots.txt, llms.txt, sitemaps and page controls, checked against what crawlers actually got.
      </Card>
      <Card icon={ArrowRightToLine} title="The visits AI sends" visual={<ReferralBars />}>
        From the tag, your logs or GA4, shown side by side and never added together.
      </Card>
      <Card icon={ShieldCheck} title="Allow or block, in one click" visual={<CrawlerSwitches />}>
        Through your Cloudflare account. Previewed first, reversible, and logged as a decision.
      </Card>
      <Card icon={Flag} title="Decisions on the chart" visual={<DecisionChart />} wide>
        Log a change and it shows up on every chart. AllSight lays out what moved after it, and never tells you it was the cause.
      </Card>
      <Card icon={SquareTerminal} title="Ask from Claude or ChatGPT" visual={<McpChat />}>
        The MCP server answers with the same numbers and labels as the dashboard.
      </Card>
    </div>
  );
}
