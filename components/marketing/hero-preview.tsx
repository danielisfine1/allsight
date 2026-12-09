import { FlaskConical, ScanEye, TriangleAlert } from "lucide-react";

// The product shot under the home page's headline: an Overview drawn in markup,
// labelled as example data. Colours follow the entity, as in the app (06 §3.3):
// OpenAI chart-1, Anthropic chart-3, Perplexity chart-4.

const NAV = ["Overview", "Crawlers", "Answers", "Pages", "Readiness", "Traffic", "Decisions", "Explorer"];

const SERIES = [
  { name: "ChatGPT", color: "var(--chart-1)", points: "0,150 43,146 86,148 129,140 171,142 214,136 257,138 300,120 343,112 386,108 429,100 471,96 514,92 557,88 600,84" },
  { name: "Claude", color: "var(--chart-3)", points: "0,168 43,166 86,167 129,165 171,166 214,164 257,165 300,132 343,122 386,118 429,114 471,110 514,106 557,102 600,98" },
  { name: "Perplexity", color: "var(--chart-4)", points: "0,160 43,158 86,160 129,156 171,157 214,154 257,152 300,150 343,148 386,149 429,146 471,144 514,142 557,141 600,138" },
];

function Stat({ label, value, detail, provenance, sampled }: { label: string; value: React.ReactNode; detail: string; provenance: string; sampled?: boolean }) {
  const Icon = sampled ? FlaskConical : ScanEye;
  return (
    <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-0.5 rounded-xl border bg-card px-4.5 py-4">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="font-mono text-[1.875rem] leading-tight font-medium tracking-[-0.02em]">{value}</span>
      <span className="text-sm text-ink-secondary">{detail}</span>
      <span className="mt-1 flex items-center gap-1 font-mono text-xs text-muted-foreground">
        <Icon className="size-3" aria-hidden />
        {provenance}
      </span>
    </div>
  );
}

export function HeroPreview() {
  return (
    <div className="overflow-hidden rounded-t-2xl border border-b-0 border-border-strong bg-background text-left shadow-[0_-24px_90px_rgba(82,191,185,0.07)]">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-card px-4.5 py-3 text-sm">
        <span className="text-muted-foreground">
          your-agency <span className="text-border-strong">/</span> example.com <span className="text-border-strong">/</span>{" "}
          <span className="text-foreground">Overview</span>
        </span>
        <span className="flex gap-2 font-mono text-xs">
          <span className="rounded-full border border-border-strong px-2.5 py-0.5 text-ink-secondary">Last 28 days</span>
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">Example data</span>
        </span>
      </div>
      <div className="flex">
        <div aria-hidden className="hidden w-48 flex-none flex-col gap-0.5 border-r px-2.5 py-4 text-base text-muted-foreground md:flex">
          {NAV.map((item, i) => (
            <span key={item} className={i === 0 ? "rounded-lg bg-muted px-3 py-1.5 text-foreground" : "px-3 py-1.5"}>
              {item}
            </span>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-5">
          <div className="flex flex-wrap gap-3">
            <Stat label="Crawled" value="1,284" detail="requests from 9 AI crawlers" provenance="measured · server logs" />
            <Stat
              label="Mentioned and cited"
              value={
                <>
                  7 of 10 <span className="text-md text-muted-foreground">±18</span>
                </>
              }
              detail="answers name you"
              provenance="sampled · 3 engines via API"
              sampled
            />
            <Stat label="Referred" value="46" detail="visits sent by AI assistants" provenance="measured · tag" />
          </div>
          <div className="flex flex-col gap-3 rounded-xl border bg-card p-4.5">
            <div className="flex flex-wrap justify-between gap-2 text-sm">
              <span className="font-medium">AI crawler requests per day</span>
              <span className="flex flex-wrap gap-3.5 text-muted-foreground">
                {SERIES.map((s) => (
                  <span key={s.name} className="flex items-center gap-1.5">
                    <span className="size-2 rounded-full" style={{ background: s.color }} />
                    {s.name}
                  </span>
                ))}
              </span>
            </div>
            <svg
              viewBox="0 0 600 190"
              className="h-44 w-full"
              preserveAspectRatio="none"
              role="img"
              aria-label="Example chart of AI crawler requests per day over 28 days. Claude's requests rise after a decision to allow ClaudeBot halfway through."
            >
              {[40, 85, 130].map((y) => (
                <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="var(--chart-grid)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              ))}
              <line x1="0" y1="175" x2="600" y2="175" stroke="var(--chart-axis)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              <line x1="292" y1="14" x2="292" y2="175" stroke="var(--accent-brand)" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
              {SERIES.map((s) => (
                <polyline key={s.name} fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" points={s.points} />
              ))}
            </svg>
            <div className="flex justify-between gap-2 font-mono text-xs text-muted-foreground">
              <span>29 Sep</span>
              <span className="text-accent-brand">◆ 14 Oct · Allowed ClaudeBot</span>
              <span>26 Oct</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 rounded-xl border bg-card px-4 py-3 text-base">
            <TriangleAlert className="size-4 text-status-warning" aria-hidden />
            <span className="font-mono text-xs text-muted-foreground uppercase">Readiness</span>
            <span className="min-w-0 flex-[1_1_16rem]">AI crawlers asked for llms.txt 12 times. It doesn&apos;t exist yet.</span>
            <span className="text-sm text-muted-foreground">Optional</span>
          </div>
        </div>
      </div>
    </div>
  );
}
