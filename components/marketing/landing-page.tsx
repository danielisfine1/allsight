import Link from "next/link";
import { ArrowRight, Check, Code, FolderGit2, Minus } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { CloneDialog } from "@/components/marketing/clone-dialog";
import { HeroPreview } from "@/components/marketing/hero-preview";
import { InstallTabs } from "@/components/marketing/install-tabs";
import { PlatformGrid } from "@/components/marketing/platform-grid";
import { Pricing } from "@/components/marketing/pricing";
import { SiteFooter, SiteHeader } from "@/components/marketing/site-chrome";
import { cn } from "@/lib/utils";

// allsight.io's home page (D29): what AllSight is, how it installs, what it
// costs, and the code for anyone who'd rather host it themselves. Shown only on
// the hosted edition (ALLSIGHT_HOSTED=1); every figure on it is example data
// except the prices (lib/plans.ts) and the facts about the code.

const container = "mx-auto w-full max-w-[75rem] px-6";
const eyebrow = "font-mono text-sm tracking-[0.08em] text-accent-brand uppercase";
const h2 = "text-balance text-[clamp(2.125rem,5vw,3.25rem)] leading-[1.05] font-semibold tracking-[-0.035em]";
const ctaPrimary = cn(buttonVariants({ size: "lg" }), "h-12 px-6 text-md font-semibold");
const ctaOutline = cn(buttonVariants({ variant: "outline", size: "lg" }), "h-12 gap-2.5 px-6 text-md");

const COLLECTS_FROM = ["Brilliant Directories", "Next.js", "Any website", "cPanel log archives", "Cloudflare", "Google Analytics 4"];

const PORTFOLIO = [
  { client: "Harbor Dental", sites: 2, crawled: "3,410", mentioned: "6 of 10", referred: 58, budget: 41 },
  { client: "Northline Realty", sites: 1, crawled: "1,284", mentioned: "7 of 10", referred: 46, budget: 63 },
  { client: "Pine and Oak Studio", sites: 1, crawled: "512", mentioned: "3 of 10", referred: 9, budget: 22 },
  { client: "Summit Legal", sites: 3, crawled: "6,022", mentioned: "8 of 10", referred: 131, budget: 88 },
];

const PRINCIPLES = [
  { tag: "Sources", title: "Official APIs only", text: "No scraping of the consumer apps. Every answer is labelled “via API”." },
  { tag: "Sampling", title: "Ranges, not single runs", text: "Each rate shows how many runs it rests on, and how far it could be off." },
  { tag: "History", title: "Never rewritten", text: "Changing a prompt or a competitor list leaves last month’s numbers as they were." },
  { tag: "Evidence", title: "Never claims cause", text: "A change is shown next to what moved. You decide what it means." },
];

function Hero({ repoUrl }: { repoUrl: string | null }) {
  return (
    <section id="top" className="border-b bg-grid">
      <div className={cn(container, "flex flex-col items-center gap-7 pt-24 text-center")}>
        <a
          href="#platform"
          className="inline-flex min-h-11 items-center gap-2.5 rounded-full border border-border-strong bg-card py-1.5 pr-4 pl-1.5 text-base text-ink-secondary hover:text-foreground"
        >
          <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold text-primary-foreground">New</span>
          Allow or block AI crawlers through Cloudflare
          <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
        </a>
        <h1 className="text-balance text-[clamp(2.875rem,8vw,5.25rem)] leading-[0.98] font-semibold tracking-[-0.048em]">
          See what AI sees.
          <br />
          <span className="text-accent-brand">Fix what it misses.</span>
        </h1>
        <p className="max-w-[38em] text-xl leading-relaxed text-ink-secondary">
          AllSight is the AI visibility platform you can host yourself. Crawler data from your own server, prompts tracked on
          ChatGPT and Claude, and the visits they send back. Every number shows where it came from.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/sign-up" className={ctaPrimary}>
            Start for free
          </Link>
          <a href="#self-host" className={ctaOutline}>
            <Code aria-hidden />
            Host it yourself
          </a>
        </div>
        <p className="font-mono text-sm text-muted-foreground">
          Free on one site · No card · {repoUrl ? "Source on GitHub" : "Source available"}
        </p>
      </div>
      <div className={cn(container, "mt-16")}>
        <HeroPreview />
      </div>
    </section>
  );
}

function CollectsFrom() {
  return (
    <section aria-label="Where AllSight collects data" className="border-b">
      <div className={cn(container, "flex flex-wrap items-center justify-center gap-x-10 gap-y-3 py-7 text-lg font-medium tracking-[-0.01em] text-muted-foreground")}>
        <span className="font-mono text-xs font-normal tracking-[0.08em] uppercase">Collects from</span>
        {COLLECTS_FROM.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
    </section>
  );
}

function Platform() {
  return (
    <section id="platform" className={cn(container, "flex scroll-mt-4 flex-col gap-13 py-28")}>
      <div className="flex flex-col items-center gap-3.5 text-center">
        <p className={eyebrow}>The platform</p>
        <h2 className={cn(h2, "max-w-[14em]")}>Everything between the crawl and the click</h2>
        <p className="max-w-[36em] text-lg text-muted-foreground">
          Use one part or all of it. Every part reads the same pages, so crawls, answers and visits line up, page by page.
        </p>
      </div>
      <PlatformGrid />
    </section>
  );
}

function Install() {
  return (
    <section id="install" className="scroll-mt-4 border-y bg-card/40">
      <div className={cn(container, "flex flex-wrap items-start gap-14 py-28")}>
        <div className="flex min-w-0 flex-[1_1_22rem] flex-col gap-4.5">
          <p className={eyebrow}>Install</p>
          <h2 className={h2}>On the stack you already have</h2>
          <p className="text-lg text-muted-foreground">
            One line in your framework, one widget, one script tag, or one Cloudflare token. Each collector only looks at AI crawlers
            and visitors sent by AI, and ignores everyone else.
          </p>
          <div className="mt-2 flex flex-wrap items-baseline gap-3.5 border-t pt-5">
            <span className="font-mono text-[2.75rem] font-medium tracking-[-0.03em]">0.33 ms</span>
            <span className="min-w-0 flex-[1_1_12rem] text-md text-muted-foreground">
              median time the Brilliant Directories widget adds before your page goes out, in its own test suite
            </span>
          </div>
          <ul className="flex flex-col gap-2 text-md text-ink-secondary">
            {["Sends after the visitor already has the page", "Does nothing at all if AllSight can’t be reached", "No cookies, and no IP addresses stored"].map(
              (item) => (
                <li key={item} className="flex gap-2.5">
                  <ArrowRight className="mt-1 size-4 flex-none text-accent-brand" aria-hidden />
                  {item}
                </li>
              ),
            )}
          </ul>
        </div>
        <div className="min-w-0 flex-[1_1_32rem]">
          <InstallTabs />
        </div>
      </div>
    </section>
  );
}

function Agencies() {
  return (
    <section id="agencies" className={cn(container, "flex scroll-mt-4 flex-wrap items-center gap-14 py-28")}>
      <div className="flex min-w-0 flex-[1_1_22rem] flex-col gap-4.5">
        <p className={eyebrow}>For agencies</p>
        <h2 className={h2}>Every client, one workspace</h2>
        <p className="text-lg text-muted-foreground">
          AllSight is built for agencies first. Each client gets its own sites, its own spending limit and its own read-only login,
          and you see them all in one portfolio.
        </p>
        <ul className="flex flex-col gap-2.5 text-md text-ink-secondary">
          {["Read-only logins for your clients", "A spending limit per client, checked before every AI call", "One line per client on your bill, so passing costs on is easy"].map(
            (item) => (
              <li key={item} className="flex gap-2.5">
                <Check className="mt-1 size-4 flex-none text-accent-brand" aria-hidden />
                {item}
              </li>
            ),
          )}
          <li className="flex gap-2.5 text-muted-foreground">
            <Minus className="mt-1 size-4 flex-none" aria-hidden />
            Coming later: reports with your brand
          </li>
        </ul>
        <a href="#pricing" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 self-start px-5 text-md")}>
          See agency pricing
        </a>
      </div>
      <div className="min-w-0 flex-[1_1_34rem] overflow-hidden rounded-2xl border border-border-strong bg-card">
        <div className="flex justify-between gap-3 border-b px-4.5 py-3.5 text-base">
          <span className="font-medium">Portfolio</span>
          <span className="font-mono text-xs text-muted-foreground">Example data · last 28 days</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-base">
            <thead>
              <tr className="border-b font-mono text-xs tracking-[0.06em] text-muted-foreground uppercase">
                <th className="px-4.5 py-2.5 text-left font-normal">Client</th>
                <th className="px-2 py-2.5 text-right font-normal">Sites</th>
                <th className="px-2 py-2.5 text-right font-normal">Crawled</th>
                <th className="px-2 py-2.5 text-right font-normal">Mentioned</th>
                <th className="px-2 py-2.5 text-right font-normal">Referred</th>
                <th className="px-4.5 py-2.5 text-left font-normal">AI budget</th>
              </tr>
            </thead>
            <tbody>
              {PORTFOLIO.map((row) => (
                <tr key={row.client} className="border-b last:border-b-0">
                  <td className="px-4.5 py-3">{row.client}</td>
                  <td className="px-2 py-3 text-right font-mono tabular-nums">{row.sites}</td>
                  <td className="px-2 py-3 text-right font-mono tabular-nums">{row.crawled}</td>
                  <td className="px-2 py-3 text-right font-mono tabular-nums">{row.mentioned}</td>
                  <td className="px-2 py-3 text-right font-mono tabular-nums">{row.referred}</td>
                  <td className="px-4.5 py-3">
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 flex-1 rounded-full bg-muted">
                        <span
                          className={cn("block h-full rounded-full", row.budget >= 80 ? "bg-status-warning" : "bg-accent-brand")}
                          style={{ width: `${row.budget}%` }}
                        />
                      </span>
                      <span className={cn("font-mono text-xs tabular-nums", row.budget >= 80 ? "text-status-warning" : "text-muted-foreground")}>{row.budget}%</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Principles() {
  return (
    <section aria-labelledby="principles-h" className="border-y">
      <div className={cn(container, "flex flex-col gap-10 py-22")}>
        <h2 id="principles-h" className="text-center text-[clamp(1.875rem,4vw,2.5rem)] leading-[1.1] font-semibold tracking-[-0.03em]">
          Numbers you can show a client
        </h2>
        <div className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
          {PRINCIPLES.map((p) => (
            <div key={p.tag} className="flex flex-col gap-2 border-t pt-5">
              <span className="font-mono text-xs text-accent-brand">{p.tag}</span>
              <h3 className="text-lg font-semibold">{p.title}</h3>
              <p className="text-md text-muted-foreground">{p.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function SelfHost({ repoUrl }: { repoUrl: string | null }) {
  const repoName = repoUrl ? repoUrl.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "") : "allsight";
  const cloneUrl = repoUrl ? `${repoUrl.replace(/\/$/, "")}.git` : "<the AllSight repository>";
  return (
    <section id="self-host" className="scroll-mt-4 border-b bg-grid">
      <div className={cn(container, "flex flex-col items-center gap-11 py-30")}>
        <div className="flex flex-col items-center gap-4.5 text-center">
          <p className={eyebrow}>Source available</p>
          <h2 className="max-w-[13em] text-balance text-[clamp(2.5rem,6.4vw,4.25rem)] leading-none font-semibold tracking-[-0.045em]">
            Don&apos;t want to pay for it?
            <br />
            <span className="text-accent-brand">Host it yourself.</span>
          </h2>
          <p className="max-w-[36em] text-[1.1875rem] leading-relaxed text-ink-secondary">
            Every line of AllSight is public. Clone it, run it on your own server for your own business, and pay nothing. Thinking
            of having an AI rebuild it? Save the tokens: here&apos;s the code.
          </p>
        </div>
        <div className="w-full max-w-[52rem] overflow-hidden rounded-2xl border border-border-strong bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5.5 py-4.5">
            <span className="flex items-center gap-2.5 text-lg">
              <FolderGit2 className="size-5 text-muted-foreground" aria-hidden />
              <strong className="font-semibold">{repoName}</strong>
            </span>
            <span className="flex flex-wrap gap-1.5 font-mono text-xs">
              <span className="rounded-full bg-accent-brand-wash px-2.5 py-0.5 text-accent-brand">FSL-1.1-ALv2</span>
              {["TypeScript", "Next.js 16", "Postgres 18"].map((t) => (
                <span key={t} className="rounded-full bg-muted px-2.5 py-0.5 text-ink-secondary">
                  {t}
                </span>
              ))}
            </span>
          </div>
          <div className="dark overflow-x-auto bg-background p-5.5 text-foreground">
            <pre className="font-mono text-[0.875rem] leading-[1.9]">
              <span className="text-accent-brand">$</span> git clone {cloneUrl}
              {"\n"}
              <span className="text-accent-brand">$</span> cd allsight &amp;&amp; cp .env.example .env
              {"\n"}
              <span className="text-accent-brand">$</span> docker compose -f deploy/compose.yml --env-file .env up -d --build
            </pre>
          </div>
          {repoUrl && (
            <div className="flex flex-wrap gap-3 border-t px-5.5 py-4.5">
              <a href={repoUrl} className={cn(buttonVariants({ variant: "secondary", size: "lg" }), "h-11 px-5 text-md font-semibold")}>
                View the code on GitHub
              </a>
              <a href={`${repoUrl.replace(/\/$/, "")}#readme`} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-5 text-md")}>
                Read the self-host guide
              </a>
            </div>
          )}
        </div>
        <div className="flex w-full max-w-[52rem] flex-wrap gap-6">
          {[
            ["2.3 KB", "the tracking tag, gzipped. Read it line by line."],
            ["MIT", "the collectors that run on your site"],
            ["2 years", "then each release becomes Apache 2.0"],
          ].map(([figure, text]) => (
            <div key={figure} className="flex min-w-0 flex-[1_1_13rem] flex-col gap-1">
              <span className="font-mono text-[1.625rem] font-medium tracking-[-0.02em]">{figure}</span>
              <span className="text-md text-muted-foreground">{text}</span>
            </div>
          ))}
        </div>
        <p className="max-w-[52rem] text-center text-base text-muted-foreground">
          You&apos;ll run the server, the Postgres backups, your own OpenAI, Anthropic and Perplexity keys, a Google OAuth app for
          GA4, and email. You can&apos;t resell AllSight as a hosted service; everything else is yours to do.
        </p>
      </div>
    </section>
  );
}

function PricingSection() {
  return (
    <section id="pricing" className={cn(container, "flex scroll-mt-4 flex-col gap-10 py-28")}>
      <div className="flex flex-col items-center gap-3.5 text-center">
        <p className={eyebrow}>Pricing</p>
        <h2 className={h2}>Free to measure. Pay for the prompts.</h2>
        <p className="max-w-[36em] text-lg text-muted-foreground">
          Measuring your site costs us almost nothing, so it&apos;s free. Every prompt run is a paid AI call with web search, so
          plans are priced by how many prompts you track.
        </p>
      </div>
      <Pricing />
    </section>
  );
}

function FinalCta({ repoUrl }: { repoUrl: string | null }) {
  return (
    <section className="border-t bg-card/40">
      <div className={cn(container, "flex flex-col items-center gap-7 py-30 text-center")}>
        <h2 className="text-balance text-[clamp(2.5rem,6.4vw,4.5rem)] leading-none font-semibold tracking-[-0.045em]">
          See what AI sees.
          <br />
          <span className="text-accent-brand">Start with the free collector.</span>
        </h2>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/sign-up" className={ctaPrimary}>
            Start for free
          </Link>
          {repoUrl && (
            <a href={repoUrl} className={ctaOutline}>
              Get the code
            </a>
          )}
        </div>
      </div>
    </section>
  );
}

export function LandingPage({ repoUrl }: { repoUrl: string | null }) {
  return (
    <div className="flex flex-1 flex-col bg-background">
      <SiteHeader repoUrl={repoUrl} />
      <main className="flex-1">
        <Hero repoUrl={repoUrl} />
        <CollectsFrom />
        <Platform />
        <Install />
        <Agencies />
        <Principles />
        <SelfHost repoUrl={repoUrl} />
        <PricingSection />
        <FinalCta repoUrl={repoUrl} />
      </main>
      <SiteFooter repoUrl={repoUrl} />
      {repoUrl && <CloneDialog repoUrl={repoUrl} />}
    </div>
  );
}
