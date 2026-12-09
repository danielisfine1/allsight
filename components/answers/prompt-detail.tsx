"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { Pause, Pencil, Play, Sparkles, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { changePromptStatus } from "@/app/actions/prompts";
import { platformColor } from "@/lib/data/catalog";
import type { PromptDetail } from "@/lib/data/types";
import { formatAgo, formatDate, formatPercent, formatRange, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { shortName, StatusLine } from "./citations-view";
import { PromptDialog } from "./prompt-dialog";
import { RunNowDialog } from "./prompt-list";
import { RateText } from "./rate";
import { RunDots } from "./run-dots";
import { sampledGrain, toWeeks } from "./series";

// The prompt detail page (08 §7, 04 C7): one prompt over the range. Results
// (mention and citation rate per engine with the likely range, run strips per
// engine per day, who else is named, your pages cited), every run, the
// competitors and citations of its answers, and its history (wording
// versions and every other change).

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function PromptDetailView({
  detail,
  range,
  siteRef,
  siteBase,
  timezone,
}: {
  detail: PromptDetail;
  range: { from: string; to: string };
  siteRef: { org: string; host: string };
  siteBase: string;
  timezone: string;
}) {
  const router = useRouter();
  const { prompt } = detail;
  const name = (id: string) => shortName(detail.engines, id);
  const color = (id: string) => {
    const e = detail.engines.find((x) => x.id === id);
    return e ? platformColor(e.platform) : "var(--foreground)";
  };
  const [metric, setMetric] = useState<"mention" | "citation">("mention");
  const [editing, setEditing] = useState(0);
  const [running, setRunning] = useState(false);
  const [pending, startTransition] = useTransition();

  const grain = sampledGrain(detail.series.map((s) => s.mention));
  const model: ChartModel | null = useMemo(
    () =>
      detail.series.length
        ? {
            series: detail.series.map((s) => ({
              id: s.engineId,
              label: name(s.engineId),
              color: color(s.engineId),
              provenance: "sampled" as const,
              source: detail.source.label,
              qualifiers: [],
              points: grain === "week" ? toWeeks(metric === "mention" ? s.mention : s.citation, range) : metric === "mention" ? s.mention : s.citation,
              gaps: [],
            })),
            unit: "ratio",
            grain,
            range,
            annotations: [],
            metricLabel: metric === "mention" ? "Runs naming you, by engine" : "Runs citing your site, by engine",
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the detail is the input
    [detail, metric, grain, range.from, range.to],
  );

  function setStatus(status: "active" | "paused") {
    startTransition(async () => {
      const result = await changePromptStatus(siteRef, [prompt.id], status);
      if (!result.ok) return void toast.error(result.error);
      toast.success(status === "paused" ? "Paused. Its scheduled runs stop; paused days show as gaps." : "Resumed. Its schedule picks up within the hour.");
      router.refresh();
    });
  }

  const s = prompt.schedule;
  const stripDays = [...new Set(detail.strips.flatMap((x) => x.days.map((d) => d.day)))].sort();
  // The site's pages, one line each (a page cited under several URLs: www, a query string).
  const own = [...detail.citations
    .filter((c) => c.owner === "own" && c.citedRuns > 0)
    .reduce((m, c) => {
      const key = c.pageId ?? pathOf(c.url);
      const was = m.get(key);
      m.set(key, was ? { ...was, citedRuns: was.citedRuns + c.citedRuns } : c);
      return m;
    }, new Map<string, PromptDetail["citations"][number]>())
    .values()].sort((a, b) => b.citedRuns - a.citedRuns);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-balance">
            “{prompt.text}”{prompt.version > 1 && <span className="ml-2 rounded border px-1 align-middle text-xs font-normal">v{prompt.version}</span>}
          </h1>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-secondary">
            <span>
              {s.cadence === "daily" ? "Daily" : `Weekly on ${WEEKDAYS[(s.weekday ?? 1) - 1]}`} · {s.samplesPerSlot} run{s.samplesPerSlot === 1 ? "" : "s"} per engine
              {s.importance === "extended" ? " (extended)" : ""}
            </span>
            <span>· {prompt.engineIds.map(name).join(", ")}</span>
            <span>
              · {prompt.market.country} · {prompt.market.language}
            </span>
            {prompt.origin === "ai_generated" && (
              <span className="inline-flex items-center gap-0.5 text-ai-generated">
                <Sparkles aria-hidden className="size-3" />
                AI-generated
              </span>
            )}
            {prompt.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </p>
          <p className="text-xs text-muted-foreground" suppressHydrationWarning>
            {prompt.status === "paused" && `Paused ${prompt.statusSince ? formatDate(prompt.statusSince.slice(0, 10)) : ""}: no scheduled runs; paused days show as gaps, not zeros. `}
            {prompt.status === "archived" && "Archived: not running. Its history is kept. "}
            {prompt.status === "active" && prompt.nextRunAt && `Next run ${formatDate(prompt.nextRunAt.slice(0, 10))} ${formatTime(prompt.nextRunAt, timezone)} (site time). `}
            {prompt.lastRunAt && `Last run ${formatAgo(prompt.lastRunAt)}.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing((k) => k + 1)}>
            <Pencil />
            Edit
          </Button>
          {prompt.status === "active" && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setStatus("paused")}>
              <Pause />
              Pause
            </Button>
          )}
          {prompt.status !== "active" && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setStatus("active")}>
              <Play />
              {prompt.status === "archived" ? "Restore" : "Resume"}
            </Button>
          )}
          {prompt.status !== "archived" && (
            <Button size="sm" onClick={() => setRunning(true)}>
              <Zap />
              Run now…
            </Button>
          )}
        </div>
      </header>

      <Tabs defaultValue="results">
        <TabsList aria-label="Prompt detail">
          <TabsTrigger value="results">Results</TabsTrigger>
          <TabsTrigger value="runs">Runs ({detail.runs.length}{detail.runsTruncated ? "+" : ""})</TabsTrigger>
          <TabsTrigger value="competitors">Competitors</TabsTrigger>
          <TabsTrigger value="citations">Citations</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="results" className="flex flex-col gap-4 pt-3">
          {!detail.runs.length ? (
            <div className="rounded-lg border border-dashed bg-card p-6">
              <EmptyState variant="awaiting" size="sm">
                No runs of this prompt in {formatRange(range.from, range.to)}. {prompt.status === "active" ? "Its schedule runs it, or use Run now." : "It isn't running."}
              </EmptyState>
            </div>
          ) : (
            <>
              <ul aria-label="By engine, in the range" className="grid gap-2 sm:grid-cols-3">
                {prompt.results.map((r) => (
                  <li key={r.engineId} className="flex flex-col gap-0.5 rounded-lg border bg-card p-3 text-sm">
                    <span className="font-medium">{name(r.engineId)}</span>
                    <span className="text-xs">
                      Named: <RateText rate={r.mention} />
                    </span>
                    <span className="text-xs">
                      Cited: <RateText rate={r.citation} />
                    </span>
                  </li>
                ))}
              </ul>
              <ChartFrame
                id="prompt-rates"
                title={metric === "mention" ? "How often each engine names you for this prompt" : "How often each engine cites your site for this prompt"}
                subtitle={
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span>
                      Share of runs per {grain}, with the likely range · {formatRange(range.from, range.to)}
                      {grain === "week" ? " · weekly: too few runs a day to read daily" : ""}
                    </span>
                    <ProvenanceBadge provenance="sampled" source={detail.source.label} />
                  </span>
                }
                controls={
                  <span className="inline-flex rounded-md border text-xs">
                    {(["mention", "citation"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={metric === m}
                        onClick={() => setMetric(m)}
                        className={cn("px-2 py-1", metric === m && "bg-muted font-medium")}
                      >
                        {m === "mention" ? "Named" : "Cited"}
                      </button>
                    ))}
                  </span>
                }
                model={model}
                timezone={timezone}
                hrefFor={() => null}
                height={200}
                status={<StatusLine source={detail.source} />}
              />
              <section aria-labelledby="strips" className="flex flex-col gap-2">
                <h2 id="strips" className="text-base font-semibold">
                  Every run, day by day
                </h2>
                <div className="overflow-x-auto rounded-lg border bg-card p-3">
                  <table className="text-xs">
                    <caption className="sr-only">Run strips per engine per day: filled = named you, hollow = didn&apos;t, ✕ = failed (not counted)</caption>
                    <thead>
                      <tr>
                        <td />
                        {stripDays.map((day) => (
                          <th key={day} scope="col" className="pr-2 pb-1 text-left text-[10px] font-normal whitespace-nowrap text-muted-foreground">
                            {formatDate(day)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {detail.strips.map((strip) => (
                        <tr key={strip.engineId}>
                          <th scope="row" className="pr-3 text-left font-medium whitespace-nowrap">
                            {name(strip.engineId)}
                          </th>
                          {stripDays.map((day) => {
                            const d = strip.days.find((x) => x.day === day);
                            return (
                              <td key={day} className="pr-2 align-middle">
                                {d ? <RunDots dots={d.dots} siteBase={siteBase} label={`${name(strip.engineId)} on ${formatDate(day)}`} timezone={timezone} /> : <span className="text-muted-foreground">·</span>}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground">Filled: named you · hollow: didn&apos;t · ✕: failed, not counted. Each dot opens that answer.</p>
              </section>
              <section aria-labelledby="named" className="grid gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <h2 id="named" className="text-base font-semibold">
                    Who else is named
                  </h2>
                  <ul className="flex flex-col gap-1 text-sm">
                    {detail.competitors.map((c) => (
                      <li key={c.name} className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className={c.kind === "brand" ? "font-semibold" : ""}>
                          {c.name}
                          {c.kind === "brand" && " (you)"}
                        </span>
                        <RateText rate={c.mention} className="text-xs" />
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex flex-col gap-2">
                  <h2 className="text-base font-semibold">Your pages cited for this prompt</h2>
                  {own.length ? (
                    <ul className="flex flex-col gap-1 text-sm">
                      {own.map((c) => (
                        <li key={c.url} className="flex items-baseline justify-between gap-2">
                          {c.pageId ? (
                            <Link href={`${siteBase}/pages/${c.pageId}`} className="truncate font-mono text-xs underline-offset-4 hover:underline">
                              {pathOf(c.url)}
                            </Link>
                          ) : (
                            <span className="truncate font-mono text-xs">{pathOf(c.url)}</span>
                          )}
                          <span className="text-xs whitespace-nowrap text-muted-foreground">{c.citedRuns} runs</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">No answer cited your site for this prompt in the range.</p>
                  )}
                </div>
              </section>
            </>
          )}
        </TabsContent>

        <TabsContent value="runs" className="pt-3">
          {detail.runs.length ? (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <table className="w-full min-w-[860px] text-sm">
                <caption className="sr-only">Every run of this prompt in the range, newest first</caption>
                <thead className="border-b text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">When (site time)</th>
                    <th scope="col" className="px-3 py-2 font-medium">Engine</th>
                    <th scope="col" className="px-3 py-2 font-medium">Model reported</th>
                    <th scope="col" className="px-3 py-2 font-medium">Searched</th>
                    <th scope="col" className="px-3 py-2 font-medium">Named you</th>
                    <th scope="col" className="px-3 py-2 font-medium">Cited you</th>
                    <th scope="col" className="px-3 py-2 font-medium">Position</th>
                    <th scope="col" className="px-3 py-2 font-medium">Competitors named</th>
                    <th scope="col" className="px-3 py-2 font-medium">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.runs.map((r) => (
                    <tr key={r.runId} className="border-b last:border-b-0">
                      <th scope="row" className="px-3 py-2 text-left font-normal whitespace-nowrap" suppressHydrationWarning>
                        <Link href={`${siteBase}/answers/runs/${r.runId}`} className="underline-offset-4 hover:underline">
                          {formatDate(r.at.slice(0, 10))} {formatTime(r.at, timezone)}
                        </Link>
                      </th>
                      <td className="px-3 py-2 text-xs">{name(r.engineId)}</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.modelReported ?? "—"}</td>
                      {r.status === "succeeded" ? (
                        <>
                          <td className="px-3 py-2 text-xs">{r.searched ? "yes" : "no"}</td>
                          <td className="px-3 py-2 text-xs">{r.mentioned ? "✓" : "—"}</td>
                          <td className="px-3 py-2 text-xs">{r.cited ? "✓" : "—"}</td>
                          <td className="px-3 py-2 text-xs tabular-nums">{r.position ? `${r.position.rank} of ${r.position.of}` : "—"}</td>
                          <td className="max-w-56 truncate px-3 py-2 text-xs">{r.competitors.join(", ") || "—"}</td>
                        </>
                      ) : (
                        <td colSpan={5} className="px-3 py-2 text-xs text-muted-foreground">
                          {r.status === "failed" ? `✕ Failed, not counted: ${r.error}` : "Running…"}
                        </td>
                      )}
                      <td className="px-3 py-2 text-xs tabular-nums text-muted-foreground">{r.costUsd === null ? "—" : `$${r.costUsd.toFixed(3)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {detail.runsTruncated && <p className="px-3 py-2 text-xs text-muted-foreground">The newest 500 runs; narrow the range to see older ones.</p>}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No runs in {formatRange(range.from, range.to)}.</p>
          )}
        </TabsContent>

        <TabsContent value="competitors" className="pt-3">
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">How often each engine names each brand for this prompt</caption>
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Brand</th>
                  <th scope="col" className="px-3 py-2 font-medium">All engines</th>
                  {detail.series.map((s) => (
                    <th key={s.engineId} scope="col" className="px-3 py-2 font-medium">
                      {name(s.engineId)}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 font-medium">Only on</th>
                </tr>
              </thead>
              <tbody>
                {detail.competitors.map((c) => (
                  <tr key={c.name} className="border-b last:border-b-0">
                    <th scope="row" className={cn("px-3 py-2 text-left", c.kind === "brand" ? "font-semibold" : "font-normal")}>
                      {c.name}
                    </th>
                    <td className="px-3 py-2 text-xs">
                      <RateText rate={c.mention} />
                    </td>
                    {detail.series.map((s) => {
                      const r = c.byEngine.find((x) => x.engineId === s.engineId);
                      return (
                        <td key={s.engineId} className="px-3 py-2 text-xs tabular-nums">
                          {r ? `${r.k}/${r.n}${r.n >= 5 ? ` · ${formatPercent(r.k / r.n, { sampled: true })}` : ""}` : "—"}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-xs">{c.onlyOn.length ? `Named by ${c.onlyOn.map(name).join(", ")} only` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabsContent>

        <TabsContent value="citations" className="pt-3">
          {detail.citations.length ? (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <table className="w-full min-w-[640px] text-sm">
                <caption className="sr-only">URLs this prompt&apos;s answers cited or retrieved</caption>
                <thead className="border-b text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">URL</th>
                    <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                    <th scope="col" className="px-3 py-2 font-medium">Cited in</th>
                    <th scope="col" className="px-3 py-2 font-medium">Retrieved in</th>
                    <th scope="col" className="px-3 py-2 font-medium">Engines</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.citations.map((c) => (
                    <tr key={c.url} className="border-b last:border-b-0">
                      <th scope="row" className="max-w-96 px-3 py-2 text-left font-normal">
                        {c.pageId ? (
                          <Link href={`${siteBase}/pages/${c.pageId}`} className="font-mono text-xs break-all underline-offset-4 hover:underline">
                            {c.url}
                          </Link>
                        ) : (
                          <span className="font-mono text-xs break-all">{c.url}</span>
                        )}
                      </th>
                      <td className="px-3 py-2 text-xs">{c.owner === "own" ? "★ You" : c.owner === "competitor" ? `Competitor · ${c.competitor}` : "Third party"}</td>
                      <td className="px-3 py-2 text-xs tabular-nums">{c.citedRuns} runs</td>
                      <td className="px-3 py-2 text-xs tabular-nums text-muted-foreground">{c.retrievedRuns} runs</td>
                      <td className="px-3 py-2 text-xs">{c.engines.map(name).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No URLs cited or retrieved in {formatRange(range.from, range.to)}.</p>
          )}
        </TabsContent>

        <TabsContent value="history" className="pt-3">
          <ol className="flex flex-col divide-y rounded-lg border bg-card text-sm">
            {detail.history.map((h, i) => (
              <li key={`${h.at}-${i}`} className="flex flex-col gap-0.5 px-3 py-2">
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{h.what}</span>
                  <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                    {formatDate(h.at.slice(0, 10))} {formatTime(h.at, timezone)} · {h.by}
                  </span>
                </span>
                {h.text && <span className="text-xs text-ink-secondary">“{h.text}”</span>}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs text-muted-foreground">A new wording starts a new version: results before and after stay separate. Schedule, engines and market change in place.</p>
        </TabsContent>
      </Tabs>

      {editing > 0 && (
        <PromptDialog
          key={editing}
          open
          onOpenChange={(open) => !open && setEditing(0)}
          siteRef={siteRef}
          groups={[]}
          engines={detail.engines}
          existing={[]}
          edit={prompt}
          defaultMarket={prompt.market}
        />
      )}
      <RunNowDialog ids={running ? [prompt.id] : null} siteRef={siteRef} onClose={() => setRunning(false)} onDone={() => setRunning(false)} />
    </div>
  );
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}
