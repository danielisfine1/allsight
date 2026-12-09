import Link from "next/link";
import { ChevronRight, CircleCheck, CircleX, ExternalLink, Info, Star } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import type { Citation, Mention, Run } from "@/lib/data/types";
import { formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { InspectorNav } from "./inspector-nav";
import { RunDots } from "./run-dots";

// The response inspector (W5, 08 §8): one run, as stored. The full answer
// with your brand underlined in ink (a "You" chip at the first mention),
// competitors as outlined chips with a colour dot and their name, citation
// numbers linked to the list on the right; the run's facts and how each was
// extracted; cited vs retrieved; and the API disclosure (C11).

const PROVIDER: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", perplexity: "Perplexity" };
const COUNTRY: Record<string, string> = { ES: "Spain", GB: "United Kingdom", US: "United States", IE: "Ireland", FR: "France", DE: "Germany", IT: "Italy", NL: "Netherlands", MX: "Mexico", CA: "Canada" };

/** A competitor keeps one colour wherever it appears (a slot from its name), next to its name: never colour alone. */
function competitorColor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `var(--chart-${2 + (h % 7)})`;
}

function Answer({ text, mentions }: { text: string; mentions: Mention[] }) {
  type Mark = { start: number; end: number; kind: "brand" | "competitor" | "cite"; label: string; n?: number };
  const marks: Mark[] = mentions.map((m) => ({ start: m.span[0], end: m.span[1], kind: m.kind, label: m.entity }));
  for (const m of text.matchAll(/\[(\d+)\]/g)) marks.push({ start: m.index!, end: m.index! + m[0].length, kind: "cite", label: m[1], n: Number(m[1]) });
  marks.sort((a, b) => a.start - b.start);
  const nodes: React.ReactNode[] = [];
  let at = 0;
  let brandSeen = false;
  for (const mark of marks) {
    if (mark.start < at) continue;
    nodes.push(text.slice(at, mark.start));
    const word = text.slice(mark.start, mark.end);
    if (mark.kind === "cite") {
      nodes.push(
        <sup key={`c${mark.start}`}>
          <a href={`#citation-${mark.n}`} className="rounded-sm px-0.5 text-[0.7em] font-medium text-accent-brand hover:underline" aria-label={`Citation ${mark.n}`}>
            {mark.n}
          </a>
        </sup>,
      );
    } else if (mark.kind === "brand") {
      const first = !brandSeen;
      brandSeen = true;
      nodes.push(
        <mark key={`b${mark.start}`} aria-label={`${word}, your brand${first ? ", first mention" : ""}`} className="bg-transparent font-medium text-foreground underline decoration-2 underline-offset-4">
          {word}
          {first && <span className="ml-1 inline-flex h-4 translate-y-[-1px] items-center rounded-sm bg-foreground px-1 align-middle text-[0.625rem] font-semibold text-background no-underline">You</span>}
        </mark>,
      );
    } else {
      nodes.push(
        <mark key={`k${mark.start}`} aria-label={`${word}, a competitor`} className="inline-flex items-center gap-1 rounded-sm border bg-transparent px-1 text-foreground">
          <span aria-hidden className="size-1.5 rounded-full" style={{ background: competitorColor(mark.label) }} />
          {word}
        </mark>,
      );
    }
    at = mark.end;
  }
  nodes.push(text.slice(at));
  return <div className="max-w-[72ch] text-[0.9375rem] leading-7 whitespace-pre-wrap">{nodes}</div>;
}

function Owner({ c, siteBase }: { c: Citation; siteBase: string }) {
  if (c.owner === "own")
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium">
        <Star aria-hidden className="size-3 fill-current" />
        You
        {c.pageId && (
          <Link href={`${siteBase}/pages/${c.pageId}`} className="font-normal text-muted-foreground underline underline-offset-4 hover:text-foreground">
            Page profile
          </Link>
        )}
      </span>
    );
  if (c.owner === "competitor")
    return (
      <span className="inline-flex items-center gap-1 text-xs">
        <span aria-hidden className="size-1.5 rounded-full" style={{ background: competitorColor(c.competitor ?? c.domain) }} />
        Competitor · {c.competitor}
      </span>
    );
  return <span className="text-xs text-muted-foreground">Third party</span>;
}

function Fact({ label, children, method }: { label: string; children: React.ReactNode; method?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">
        {children}
        {method && <span className="ml-1 text-xs text-muted-foreground">({method})</span>}
      </dd>
    </div>
  );
}

function Yes({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      {ok ? <CircleCheck aria-hidden className="size-3.5 text-status-good" /> : <CircleX aria-hidden className="size-3.5 text-muted-foreground" />}
      {children}
    </span>
  );
}

export function Inspector({ run, siteBase, timezone, brand }: { run: Run; siteBase: string; timezone: string; brand: string }) {
  const engine = run.engine.label.split(" · ")[0];
  // A queued run isn't in its strip yet: it counts as the next one.
  const found = run.siblings.findIndex((s) => s.runId === run.id);
  const index = found >= 0 ? found : run.siblings.length;
  const total = found >= 0 ? run.siblings.length : run.siblings.length + 1;
  const href = (id: string) => `${siteBase}/answers/runs/${id}`;
  const prev = index > 0 ? href(run.siblings[index - 1].runId) : null;
  const next = found >= 0 && index < run.siblings.length - 1 ? href(run.siblings[index + 1].runId) : null;
  const at = run.completedAt ?? run.scheduledFor;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(at));
  const cited = run.citations.filter((c) => c.kind === "cited");
  const retrieved = run.citations.filter((c) => c.kind === "retrieved");
  const ownCited = cited.filter((c) => c.owner === "own").length;
  const mentionedHits = run.siblings.filter((s) => s.status === "succeeded" && s.mentioned).length;
  const done = run.siblings.filter((s) => s.status === "succeeded").length;
  const provider = PROVIDER[run.engine.platform] ?? run.engine.platform;
  const brandHit = run.mentions.find((m) => m.kind === "brand");

  return (
    <div className="@container flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Run {index + 1} of {total} · {engine} · {formatDate(day, { year: true })} {formatTime(at, timezone)} ({timezone.replace("_", " ")})
        </p>
        <InspectorNav prev={prev} next={next} position={`${index + 1} / ${total}`} />
      </div>
      <p className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-ink-secondary">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        Answer obtained through the {provider} API ({run.modelReported ?? run.engine.label}, web search, market {COUNTRY[run.market.country] ?? run.market.country} · {run.market.language}). The consumer {engine} app can answer differently.
      </p>

      <div className="grid gap-5 @3xl:grid-cols-[minmax(0,1fr)_240px] @5xl:grid-cols-[200px_minmax(0,1fr)_240px]">
        <dl className="order-2 flex flex-col gap-3 @3xl:col-span-2 @3xl:grid @3xl:grid-cols-3 @5xl:order-1 @5xl:col-span-1 @5xl:flex">
          <Fact label={`Prompt · v${run.promptVersion}`}>
            <Link href={`${siteBase}/answers/prompts?prompt=${run.promptId}`} className="hover:underline hover:underline-offset-4">
              “{run.promptText}”
            </Link>
          </Fact>
          <Fact label="Engine">{run.engine.label}</Fact>
          <Fact label="Model reported">{run.modelReported ?? "—"}</Fact>
          <Fact label="Searched the web">
            <Yes ok={run.searched}>{run.searched ? `Yes, ${run.searchQueries.length} queries` : "No"}</Yes>
          </Fact>
          <Fact label="Status">
            {run.status === "succeeded" ? (
              <Yes ok>Completed{run.costUsd !== null && ` · $${run.costUsd.toFixed(3)}`}</Yes>
            ) : run.status === "failed" ? (
              <Yes ok={false}>Failed: {run.error}</Yes>
            ) : (
              <span className="text-accent-brand">{run.status === "running" ? "Running…" : "Queued"}</span>
            )}
          </Fact>
          <div className="border-t pt-3" />
          <Fact label="Mentioned" method={brandHit ? `rule: “${brand}”` : "rule"}>
            <Yes ok={run.mentioned}>{run.mentioned ? "Yes" : "No"}</Yes>
          </Fact>
          <Fact label="Position" method="rule">
            {run.position ? `${run.position.rank} of ${run.position.of} brands named` : "—"}
          </Fact>
          <Fact label="Cited">
            <Yes ok={run.cited}>{run.cited ? `Yes, ${ownCited} of ${cited.length} citations` : `No (${cited.length} citations, none yours)`}</Yes>
          </Fact>
          <ProvenanceBadge provenance="sampled" source="API answers" details={["One run is one sample: answers vary from run to run. Rates come from many runs, with their range."]} />
          {run.raw && (
            <Collapsible>
              <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-xs font-medium">
                <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
                Raw payload
              </CollapsibleTrigger>
              <CollapsibleContent>
                <pre className="mt-1.5 max-h-80 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[0.6875rem] leading-4">{run.raw}</pre>
              </CollapsibleContent>
            </Collapsible>
          )}
        </dl>

        <section aria-label="Answer" className="order-1 flex min-w-0 flex-col gap-3 @5xl:order-2">
          {run.searchQueries.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Searched for: {run.searchQueries.map((q) => `“${q}”`).join(" · ")}
            </p>
          )}
          {run.status === "succeeded" ? (
            <Answer text={run.text} mentions={run.mentions} />
          ) : (
            <p className="text-sm text-muted-foreground">{run.status === "failed" ? "No answer: the run failed and isn't counted in any rate." : "The answer appears when the run finishes."}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
            <span>This prompt on {engine}:</span>
            <RunDots dots={run.siblings} siteBase={siteBase} label={`Runs of this prompt on ${engine}`} timezone={timezone} />
            <span className="tabular-nums">
              {mentionedHits} of {done} runs mentioned you
            </span>
          </div>
          {run.otherEngines.length > 0 && (
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              <span className="text-muted-foreground">Same prompt on the other engines:</span>
              {run.otherEngines.map((o) => (
                <Link key={o.runId} href={href(o.runId)} replace scroll={false} className="underline underline-offset-4">
                  {PROVIDER[o.engineId.split(".")[0]] === "OpenAI" ? "ChatGPT" : PROVIDER[o.engineId.split(".")[0]] === "Anthropic" ? "Claude" : "Perplexity"}
                </Link>
              ))}
            </p>
          )}
        </section>

        <section aria-labelledby="citations-title" className="order-1 flex flex-col gap-3 @3xl:order-1 @5xl:order-3">
          <h3 id="citations-title" className="text-xs font-medium tracking-[0.04em] text-muted-foreground uppercase">
            Cited ({cited.length})
          </h3>
          <ol className="flex flex-col gap-2.5">
            {cited.map((c) => (
              <li key={c.rank} id={`citation-${c.rank}`} className={cn("flex scroll-mt-24 gap-2 rounded-md p-1 target:bg-accent-brand-wash", c.owner === "own" && "bg-muted/50")}>
                <span className="w-4 shrink-0 text-right text-xs font-medium text-accent-brand tabular-nums">{c.rank}</span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate text-sm font-medium hover:underline">
                    {c.domain}
                    <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                  <span className="truncate text-xs text-muted-foreground">{c.title}</span>
                  <Owner c={c} siteBase={siteBase} />
                  {c.citedPassage && <q className="text-xs text-ink-secondary italic">{c.citedPassage}</q>}
                </div>
              </li>
            ))}
          </ol>
          {retrieved.length > 0 && (
            <Collapsible>
              <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-xs font-medium tracking-[0.04em] text-muted-foreground uppercase">
                <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
                Retrieved, not cited ({retrieved.length})
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p className="mt-1 text-xs text-muted-foreground">The engine consulted these but linked something else. They don&apos;t count as citations.</p>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {retrieved.map((c) => (
                    <li key={c.rank} className="flex flex-col text-xs">
                      <span className="truncate font-medium">{c.domain}</span>
                      <span className="truncate text-muted-foreground">{c.title}</span>
                      <Owner c={c} siteBase={siteBase} />
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </section>
      </div>
    </div>
  );
}
