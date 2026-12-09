"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { PanelLeftClose, PanelLeftOpen, ZoomIn, ZoomOut } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ChartFrame, ChartToolbarSegments } from "@/components/charts/chart-frame";
import type { PointAction, PointTarget } from "@/components/charts/dense-chart";
import { SourceStateLabel } from "@/components/controls/freshness";
import { useLogDecision } from "@/components/decisions/log-decision";
import { EmptyState } from "@/components/empty-state";
import { usePending } from "@/components/pending";
import type { SiteRef } from "@/app/actions/access";
import { addDays, type IsoDate } from "@/lib/dates";
import type { Annotation, Engine, ExplorerDimension, ExplorerMetricInfo, ExplorerQuery, ExplorerResponse, ExplorerSeries, Filter, PlatformId, SavedViewList } from "@/lib/data/types";
import { CONTROL_BAR_DIMS, explorerHref, parseExplorerState, type ExplorerState } from "@/lib/explorer-state";
import { formatAgo, formatDate, formatRange } from "@/lib/format";
import { hrefWith, parseViewState, type GrainParam, type ResolvedRange } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { DIMENSION_INFO, METRIC_INFO, seriesLabel, valueLabel } from "./catalog";
import { describeFilter, explorerCsv } from "./csv";
import { byLabel, chartModels } from "./model";
import { QueryPanel } from "./query-panel";
import { ResultTable } from "./result-table";
import { RowsDrawer, type RowsTarget } from "./rows-drawer";

// Explorer (10 W3, 05 §2.2): the query on the left (collapsible), the answer
// on the right: one chart (ECharts, the dense engine; stacked panels for
// metrics of different units, or one indexed panel), the table twin, CSV with
// a provenance column, and the rows drawer behind any point (05 §3). Zooming
// (drag, double click, − / +, [ and ]) changes the page's range in the URL,
// so Back undoes it (05 §5.1).

export type ExplorerProps = {
  state: ExplorerState;
  query: ExplorerQuery;
  result: ExplorerResponse | null;
  catalog: ExplorerMetricInfo[];
  crawlerSources: ExplorerResponse["crawlerSources"];
  /** Why the query was refused (a hand-edited link asking for what no source records). */
  problem: string | null;
  views: SavedViewList;
  annotations: Annotation[];
  engines: Engine[];
  site: { ref: SiteRef; base: string; host: string; timezone: string };
  range: ResolvedRange;
  grainParam: GrainParam;
  today: IsoDate;
};

export function Explorer({ state, query, result, catalog, crawlerSources, problem, views, annotations, engines, site, range, grainParam, today }: ExplorerProps) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const log = useLogDecision();
  const [panelOpen, setPanelOpen] = useState(true);
  const [rows, setRows] = useState<RowsTarget | null>(null);
  const info = useMemo(() => new Map(catalog.map((m) => [m.id, m])), [catalog]);
  const engineNames = useMemo(() => Object.fromEntries(engines.map((e) => [e.id, e.label.split(" · ")[0] ?? e.id])), [engines]);
  const crawlerSource = result?.crawlerSource ?? crawlerSources.find((s) => s.primary)?.source ?? "logs";

  const models = useMemo(() => (result ? chartModels(result, query, { index: state.index, annotations }) : []), [result, query, state.index, annotations]);
  const multiples = state.layout === "multiples" && query.metrics.length === 1 && !state.index;
  const height = multiples ? 120 : models.length > 2 ? 140 : models.length === 2 ? 180 : 260;

  const goRange = useCallback(
    (from: IsoDate, to: IsoDate) => {
      const end = to > today ? today : to;
      const start = from > end ? end : from;
      navigate(hrefWith(pathname, new URLSearchParams(search), { range: { from: start, to: end } }));
    },
    [navigate, pathname, search, today],
  );
  const zoom = (factor: number) => {
    const days = range.days;
    const mid = addDays(range.from, Math.floor(days / 2));
    const half = Math.max(0, Math.round((days * factor) / 2));
    goRange(addDays(mid, -half), addDays(mid, Math.max(0, Math.round(days * factor) - half - 1)));
  };
  const shift = (direction: 1 | -1) => goRange(addDays(range.from, direction * range.days), addDays(range.to, direction * range.days));

  /** A series narrowed to its own key: the key's values become filters (the control bar's or the Explorer's). */
  const narrowedHref = (s: ExplorerSeries, patch: Partial<ExplorerState>, bucket?: { from: IsoDate; to: IsoDate }) => {
    const current = new URLSearchParams(search);
    const view = parseViewState(current);
    const keyFilters = Object.entries(s.key) as [ExplorerDimension, string][];
    const barFilters: Filter[] = [
      ...view.filters.filter((f) => !keyFilters.some(([d]) => d === f.dim)),
      ...keyFilters.filter(([d]) => (CONTROL_BAR_DIMS as string[]).includes(d)).map(([d, v]) => ({ dim: d as Filter["dim"], op: "in" as const, values: [v] })),
    ];
    const base = hrefWith(pathname, current, { filters: barFilters, ...(bucket ? { range: bucket } : {}) });
    const x = parseExplorerState(current);
    const where = [
      ...x.where.filter((f) => !keyFilters.some(([d]) => d === f.dim)),
      ...keyFilters.filter(([d]) => !(CONTROL_BAR_DIMS as string[]).includes(d)).map(([d, v]) => ({ dim: d, op: "in" as const, values: [v] })),
    ];
    return explorerHref(pathname, new URLSearchParams(base.split("?")[1] ?? ""), { where, ...patch });
  };

  const seriesById = useMemo(() => new Map((result?.series ?? []).map((s) => [s.id, s])), [result]);

  const openRows = useCallback(
    (s: ExplorerSeries, from: IsoDate, to: IsoDate) => {
      const charted = (result?.series ?? []).filter((x) => x.metric === s.metric && x.charted && !x.rest);
      setRows({
        title: `${seriesLabel(s, true)}: the rows behind it`,
        request: {
          metric: s.metric,
          key: s.key,
          ...(s.rest ? { exclude: charted.map((x) => x.key) } : {}),
          filters: query.filters,
          from,
          to,
          ...(query.crawlerSource ? { crawlerSource: query.crawlerSource } : {}),
        },
      });
    },
    [result, query.filters, query.crawlerSource],
  );

  const pointMenu = (target: PointTarget): PointAction[] => {
    const s = seriesById.get(target.series.id);
    if (!s) return [];
    const m = info.get(s.metric);
    const { from, to } = target.bucket;
    const grain = query.grain === "day" ? "day" : query.grain === "week" ? "week" : "month";
    const actions: PointAction[] = [];
    if (m?.rows) actions.push({ label: "Show the rows behind it", onSelect: () => openRows(s, from, to) });
    if (m?.dimensions.includes("page") && !query.breakdown.includes("page") && !s.rest) {
      actions.push({ label: "Which pages?", onSelect: () => navigate(narrowedHref(s, { metrics: [s.metric], by: ["page"], top: 12 }, { from, to })) });
    }
    if (query.grain !== "day" || range.days > 1) actions.push({ label: `Zoom to this ${grain}`, onSelect: () => goRange(from, to) });
    if (!s.rest && Object.keys(s.key).length) actions.push({ label: "Only this series", onSelect: () => navigate(narrowedHref(s, { by: [] })) });
    if (log) {
      const platform = s.key.platform as PlatformId | undefined;
      actions.push({ label: "Log a change here", onSelect: () => log.open({ date: from, ...(platform ? { affects: { platforms: [platform] } } : {}) }) });
    }
    return actions;
  };

  function onKeyDown(event: React.KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.metaKey || event.ctrlKey || event.altKey || target.closest("input, textarea, [role=combobox], [role=menu], [role=dialog]")) return;
    if (event.key === "[") shift(-1);
    else if (event.key === "]") shift(1);
    else if (event.key === "+" || event.key === "=") zoom(0.5);
    else if (event.key === "-") zoom(2);
    else return;
    event.preventDefault();
  }

  const unavailable = query.metrics.map((m) => info.get(m)).filter((m): m is ExplorerMetricInfo => !!m && !m.available);
  const title = `${query.metrics.map((m) => METRIC_INFO[m].label).join(", ")}${byLabel(query.breakdown)}`;
  const grainWord = query.grain === "day" ? "daily" : query.grain === "week" ? "weekly" : "monthly";
  const hiddenFilters = (result?.series ?? []).flatMap((s) => s.unsupportedFilters.map((d) => `${METRIC_INFO[s.metric].label}|${d}`));
  const unsupported = [...new Set(hiddenFilters)].map((x) => x.split("|") as [string, keyof typeof DIMENSION_INFO]);

  // Said in the UI's words when the catalog explains it; the server's sentence otherwise.
  const refused = query.metrics.flatMap((m) =>
    query.breakdown.filter((d) => info.get(m) && !info.get(m)!.dimensions.includes(d)).map((d) => `${METRIC_INFO[m].label} can't be broken down by ${DIMENSION_INFO[d].label.toLowerCase()}: its source doesn't record it.`),
  );
  const empty = !result ? (
    <EmptyState variant="error" title="This view can't be drawn">
      {refused.length ? refused.join(" ") : problem} Change the breakdown or remove the metric in the query.
    </EmptyState>
  ) : models.length ? null : unavailable.length === query.metrics.length ? (
    <EmptyState
      variant="not_connected"
      actions={
        <Link href={`${site.base}/setup/sources`} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Set up sources
        </Link>
      }
    >
      {unavailable.map((m) => `${METRIC_INFO[m.id].label}: ${m.reason}`).join(" ")}
    </EmptyState>
  ) : result.sources.some((s) => s.status === "awaiting_first_data") ? (
    <EmptyState variant="awaiting">{result.sources.find((s) => s.status === "awaiting_first_data")?.note ?? "Waiting for the first data. This fills in automatically."}</EmptyState>
  ) : (
    <EmptyState
      variant="filtered"
      actions={
        <>
          {query.filters.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => navigate(explorerHref(pathname, new URLSearchParams(hrefWith(pathname, new URLSearchParams(search), { filters: [] }).split("?")[1] ?? ""), { where: [] }))}>
              Clear the filters
            </Button>
          )}
          {range.days < 90 && (
            <Button variant="ghost" size="sm" onClick={() => navigate(hrefWith(pathname, new URLSearchParams(search), { range: { preset: "90d" } }))}>
              Widen to 90 days
            </Button>
          )}
        </>
      }
    >
      Nothing to draw for {formatRange(range.from, range.to)}
      {query.filters.length ? ` with ${query.filters.map((f) => describeFilter(f)).join(" and ")}` : ""}: no data from these sources in the range.
    </EmptyState>
  );

  const controls = (
    <>
      <Toolbar.Button render={<Button variant="ghost" size="icon-sm" onClick={() => zoom(2)} />} aria-label="Zoom out (−)" aria-keyshortcuts="-" title="Zoom out (−). Double click the chart too.">
        <ZoomOut />
      </Toolbar.Button>
      <Toolbar.Button render={<Button variant="ghost" size="icon-sm" onClick={() => zoom(0.5)} disabled={range.days <= 1} />} aria-label="Zoom in (+)" aria-keyshortcuts="+" title="Zoom in (+). Or drag across the chart.">
        <ZoomIn />
      </Toolbar.Button>
      {query.metrics.length === 1 && !state.index && query.breakdown.length > 0 && (
        <ChartToolbarSegments
          label="Layout"
          value={state.layout}
          options={[
            { value: "lines", label: "Lines" },
            { value: "multiples", label: "Small multiples" },
          ]}
          onChange={(layout) => navigate(explorerHref(pathname, new URLSearchParams(search), { layout }))}
        />
      )}
    </>
  );

  return (
    <div className={cn("grid items-start gap-4", panelOpen && "lg:grid-cols-[320px_minmax(0,1fr)]")} onKeyDown={onKeyDown}>
      {panelOpen && (
        <QueryPanel state={state} catalog={catalog} crawlerSources={crawlerSources} crawlerSource={crawlerSource} views={views} site={site} range={range} grainParam={grainParam} />
      )}
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen}>
            {panelOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
            {panelOpen ? "Hide the query" : "Show the query"}
          </Button>
          <span className="text-xs text-muted-foreground">
            [ ] previous / next period · + − zoom · drag across the chart to zoom · click a point for its rows
          </span>
        </div>
        <ChartFrame
          id="explorer"
          title={title}
          subtitle={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                {formatRange(range.from, range.to)} · {grainWord}
                {query.compare ? ` · vs ${formatRange(query.compare.from, query.compare.to)}` : ""}
                {state.index ? " · indexed: each series' first value = 100" : ""}
              </span>
              {query.filters.length > 0 && <span>· {query.filters.map((f) => describeFilter(f, labelsOf(result))).join("; ")}</span>}
            </span>
          }
          controls={controls}
          model={models[0] ?? null}
          panels={models}
          engine="echarts"
          multiples={multiples}
          height={height}
          empty={empty}
          timezone={site.timezone}
          hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${site.base}/decisions/${a.id}` : null)}
          pointMenu={pointMenu}
          onZoom={({ from, to }) => goRange(from, to)}
          csv={result ? () => explorerCsv(result, query, site) : undefined}
          table={
            result
              ? (hidden) => (
                  <ResultTable
                    result={result}
                    query={query}
                    models={models}
                    hidden={hidden}
                    caption={title}
                    onRows={(s) => (info.get(s.metric)?.rows ? openRows(s, query.range.from, query.range.to) : null)}
                  />
                )
              : undefined
          }
          status={
            <>
              {result?.sources.map((s) => (
                <p key={s.source} className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
                  <span>Source: {s.label}</span>
                  <span aria-hidden>·</span>
                  <SourceStateLabel status={s.status} />
                  {s.lastDataAt && <span>· updated {formatAgo(s.lastDataAt)}</span>}
                  {s.dataThrough && <span>· data through {formatDate(s.dataThrough)}</span>}
                  {s.note && <span>· {s.note}</span>}
                </p>
              ))}
              {crawlerSources.length > 1 && query.metrics.some((m) => METRIC_INFO[m].family === "crawlers") && (
                <p>
                  Crawler numbers from {crawlerSource === "logs" ? "the server logs" : "Cloudflare"} only: the two sources count the same requests and are never added together.
                </p>
              )}
              {unsupported.map(([metric, dim]) => (
                <p key={`${metric}-${dim}`}>
                  {metric} isn&apos;t filtered by {DIMENSION_INFO[dim].label.toLowerCase()}: its source doesn&apos;t record it.
                </p>
              ))}
              {result &&
                models.length > 0 &&
                query.metrics
                  .filter((m) => info.get(m)?.available && !result.series.some((s) => s.metric === m))
                  .map((m) => <p key={`none-${m}`}>{METRIC_INFO[m].label}: no data in this range for these filters.</p>)}
              {unavailable.map((m) => (
                <p key={m.id}>
                  {METRIC_INFO[m.id].label}: {m.reason}
                </p>
              ))}
              {result?.truncated.map((t) => (
                <p key={t.metric}>
                  {METRIC_INFO[t.metric].label} has {t.total} series: the table holds the 100 largest. Add a filter to see the others.
                </p>
              ))}
              {models.length > 1 && <p>Different metrics are stacked panels on one time axis, never a second scale.</p>}
              {result?.series.some((s) => s.unit === "ratio" || s.metric.endsWith("_unique")) && (
                <p>Shares are k of n with their likely range where sampled; a range&apos;s distinct counts and shares are worked out over the whole range, never added up from the days.</p>
              )}
            </>
          }
        />
      </div>
      <RowsDrawer target={rows} site={site} engines={engineNames} onClose={() => setRows(null)} />
    </div>
  );
}

/** Names the answer knows for filter values (a crawler's token, a page's path). */
function labelsOf(result: ExplorerResponse | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of result?.series ?? []) {
    for (const [dim, value] of Object.entries(s.key) as [ExplorerDimension, string][]) out.set(`${dim}:${value}`, valueLabel(dim, value, s.labels[dim]));
  }
  return out;
}
