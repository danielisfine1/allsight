"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Check, Link2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { SimpleSelect } from "@/components/forms/simple-select";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { usePending } from "@/components/pending";
import type { SiteRef } from "@/app/actions/access";
import { loadValues } from "@/app/[org]/[site]/explorer/actions";
import { SOURCES } from "@/lib/data/catalog";
import type { ExplorerDimension, ExplorerFilter, ExplorerMetricId, ExplorerMetricInfo, ExplorerResponse, FacetValue, SavedViewList } from "@/lib/data/types";
import { CONTROL_BAR_DIMS, explorerHref, MAX_METRICS, TOP_OPTIONS, type ExplorerState } from "@/lib/explorer-state";
import { formatCount } from "@/lib/format";
import { hrefWith, type GrainParam, type ResolvedRange } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { DIMENSION_INFO, FAMILY_LABELS, METRIC_INFO, valueLabel, type MetricFamily } from "./catalog";
import { SavedViews } from "./saved-views";

// The query (05 §2.2, W3's left column): metrics, up to two breakdowns, the
// Explorer's own filters, grain, the crawler source, series and index.
// Everything is written into the URL as it changes (no Run button): the page
// re-reads in one transition, the previous frame dimmed meanwhile. A
// breakdown or filter is offered only where the chosen metrics' sources
// record it (the server's catalog); the rest are listed, disabled, with why.

const FAMILIES: MetricFamily[] = ["crawlers", "answers", "readiness", "traffic"];

export function QueryPanel({
  state,
  catalog,
  crawlerSources,
  crawlerSource,
  views,
  site,
  range,
  grainParam,
}: {
  state: ExplorerState;
  catalog: ExplorerMetricInfo[];
  crawlerSources: ExplorerResponse["crawlerSources"];
  crawlerSource: "logs" | "cloudflare";
  views: SavedViewList;
  site: { ref: SiteRef; base: string };
  range: ResolvedRange;
  grainParam: GrainParam;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const go = (patch: Partial<ExplorerState>) => navigate(explorerHref(pathname, new URLSearchParams(search), patch));
  const info = new Map(catalog.map((m) => [m.id, m]));
  const chosen = state.metrics.map((m) => info.get(m)).filter((m): m is ExplorerMetricInfo => !!m);
  // A dimension every chosen metric's source records (implicit ones aside).
  const common = (dim: ExplorerDimension) => chosen.every((m) => m.dimensions.includes(dim));
  const whyNot = (dim: ExplorerDimension) => chosen.filter((m) => !m.dimensions.includes(dim)).map((m) => METRIC_INFO[m.id].label);
  const crawl = chosen.some((m) => METRIC_INFO[m.id].family === "crawlers");

  function setMetrics(metrics: ExplorerMetricId[]) {
    // Breakdowns and filters a new metric can't use go: the page would refuse them.
    const next = metrics.map((m) => info.get(m)).filter((m): m is ExplorerMetricInfo => !!m);
    const by = state.by.filter((d) => next.every((m) => m.dimensions.includes(d)));
    const where = state.where.filter((f) => next.some((m) => m.dimensions.includes(f.dim as ExplorerDimension)));
    go({ metrics, by, where });
  }

  const dims = (Object.keys(DIMENSION_INFO) as ExplorerDimension[]).filter((d) => !(CONTROL_BAR_DIMS as string[]).includes(d) || d === "platform" || d === "folder");
  const breakdownOptions = (other: ExplorerDimension | undefined) => [
    { value: "none", label: "None" },
    ...dims
      .filter((d) => chosen.some((m) => m.dimensions.includes(d)) && d !== other)
      .map((d) => ({ value: d, label: common(d) ? DIMENSION_INFO[d].label : `${DIMENSION_INFO[d].label} (not for ${whyNot(d).join(", ")})`, disabled: !common(d) })),
  ];

  function copyLink() {
    void navigator.clipboard.writeText(window.location.href).then(
      () => toast.success("Link copied: it opens this exact view."),
      () => toast.error("Couldn't copy the link."),
    );
  }

  return (
    <aside aria-label="Query" className="flex flex-col gap-4 rounded-lg border bg-card p-4 text-sm">
      <section aria-labelledby="xq-metrics" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 id="xq-metrics" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Metrics
          </h2>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="sm" disabled={state.metrics.length >= MAX_METRICS} aria-label="Add a metric" />}
            >
              <Plus />
              Add
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-80">
              {FAMILIES.map((family, i) => {
                const items = catalog.filter((m) => METRIC_INFO[m.id].family === family);
                if (!items.length) return null;
                return (
                  <DropdownMenuGroup key={family}>
                    {i > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuLabel>{FAMILY_LABELS[family]}</DropdownMenuLabel>
                    {items.map((m) => {
                      const picked = state.metrics.includes(m.id);
                      const missing = state.by.filter((d) => !m.dimensions.includes(d));
                      const reason = !m.available ? m.reason : missing.length ? `Can't be broken down by ${missing.map((d) => DIMENSION_INFO[d].label.toLowerCase()).join(" or ")}.` : null;
                      return (
                        <DropdownMenuItem key={m.id} disabled={picked || !!reason} onClick={() => setMetrics([...state.metrics, m.id])} className="flex flex-col items-start gap-0.5">
                          <span className="flex w-full items-center gap-1.5">
                            {METRIC_INFO[m.id].label}
                            <ProvenanceGlyph provenance={m.provenance} className="size-3 text-muted-foreground" />
                            {picked && <Check className="ml-auto size-3.5" />}
                          </span>
                          {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuGroup>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <ul className="flex flex-col gap-1">
          {state.metrics.map((id) => {
            const m = info.get(id);
            return (
              <li key={id} className="flex items-start gap-2 rounded-md border px-2 py-1.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5 font-medium">
                    {METRIC_INFO[id].label}
                    {m && <ProvenanceGlyph provenance={m.provenance} className="size-3 text-muted-foreground" />}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {m?.available === false ? m.reason : m?.source ? SOURCES[m.source].label : ""}
                    {m?.implicit ? ` · always per ${DIMENSION_INFO[m.implicit].label.toLowerCase()}` : ""}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={state.metrics.length === 1}
                  onClick={() => setMetrics(state.metrics.filter((x) => x !== id))}
                  aria-label={`Remove ${METRIC_INFO[id].label}`}
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="xq-by" className="flex flex-col gap-2">
        <h2 id="xq-by" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Break down by
        </h2>
        <SimpleSelect
          label="Break down by"
          size="sm"
          className="w-full"
          value={state.by[0] ?? "none"}
          options={breakdownOptions(state.by[1])}
          onChange={(d) => go({ by: d === "none" ? [] : [d as ExplorerDimension, ...state.by.slice(1)] })}
        />
        {state.by[0] && (
          <SimpleSelect
            label="Then by"
            size="sm"
            className="w-full"
            value={state.by[1] ?? "none"}
            options={breakdownOptions(state.by[0]).map((o) => (o.value === "none" ? { ...o, label: "No second breakdown" } : o))}
            onChange={(d) => go({ by: d === "none" ? [state.by[0]!] : [state.by[0]!, d as ExplorerDimension] })}
          />
        )}
      </section>

      <section aria-labelledby="xq-filters" className="flex flex-col gap-2">
        <h2 id="xq-filters" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Filters
        </h2>
        <p className="text-xs text-muted-foreground">Platform and folder are in the bar above, for every section.</p>
        <ExplorerFilters
          filters={state.where}
          dims={dims.filter((d) => !(CONTROL_BAR_DIMS as string[]).includes(d) && chosen.some((m) => m.dimensions.includes(d)))}
          onChange={(where) => go({ where })}
          site={site.ref}
          range={range}
          crawlerSource={crawlerSource}
        />
      </section>

      <section aria-labelledby="xq-options" className="flex flex-col gap-3">
        <h2 id="xq-options" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Options
        </h2>
        <div className="flex flex-col gap-1.5">
          <span id="xq-grain" className="text-xs text-muted-foreground">
            Grain
          </span>
          <ToggleGroup
            aria-labelledby="xq-grain"
            value={[grainParam]}
            onValueChange={(v: string[]) => v[0] && navigate(hrefWith(pathname, new URLSearchParams(search), { grain: v[0] as GrainParam }))}
            variant="outline"
            size="sm"
            spacing={0}
          >
            <ToggleGroupItem value="auto">Auto</ToggleGroupItem>
            <ToggleGroupItem value="day" disabled={range.days > 400}>
              Day
            </ToggleGroupItem>
            <ToggleGroupItem value="week">Week</ToggleGroupItem>
            <ToggleGroupItem value="month" disabled={range.days < 60}>
              Month
            </ToggleGroupItem>
          </ToggleGroup>
          <span className="text-xs text-muted-foreground">No hourly grain: AllSight keeps daily rollups.</span>
        </div>
        {crawl && crawlerSources.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="xq-source" className="text-xs font-normal text-muted-foreground">
              Crawler source (never added together)
            </Label>
            <SimpleSelect
              id="xq-source"
              size="sm"
              className="w-full"
              value={crawlerSource}
              options={crawlerSources.map((s) => ({ value: s.source, label: `${SOURCES[s.source].label}${s.primary ? " (primary)" : ""}` }))}
              onChange={(src) => go({ src: crawlerSources.find((s) => s.source === src)?.primary ? null : src })}
            />
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="xq-top" className="text-xs font-normal text-muted-foreground">
            Series drawn per metric (the rest as All others)
          </Label>
          <SimpleSelect
            id="xq-top"
            size="sm"
            className="w-full"
            value={String(state.top)}
            options={TOP_OPTIONS.map((n) => ({ value: String(n), label: `Top ${n}` }))}
            onChange={(n) => go({ top: Number(n) })}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="xq-index" className="flex flex-col items-start gap-0.5 font-normal">
            Index to 100
            <span className="text-xs text-muted-foreground">Each series ÷ its first value: compare shapes, not sizes.</span>
          </Label>
          <Switch id="xq-index" checked={state.index} onCheckedChange={(index) => go({ index })} />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button variant="outline" size="sm" onClick={copyLink}>
          <Link2 />
          Copy link
        </Button>
        <SavedViews views={views} site={site} />
      </div>
    </aside>
  );
}

function ExplorerFilters({
  filters,
  dims,
  onChange,
  site,
  range,
  crawlerSource,
}: {
  filters: ExplorerFilter[];
  dims: ExplorerDimension[];
  onChange: (filters: ExplorerFilter[]) => void;
  site: SiteRef;
  range: ResolvedRange;
  crawlerSource: "logs" | "cloudflare";
}) {
  const [values, setValues] = useState<Partial<Record<ExplorerDimension, FacetValue[]>>>({});
  const [adding, setAdding] = useState<ExplorerDimension | null>(null);
  const [open, setOpen] = useState(false);
  const unused = dims.filter((d) => !filters.some((f) => f.dim === d));

  async function load(dim: ExplorerDimension) {
    if (values[dim]) return;
    const result = await loadValues(site, { dim, from: range.from, to: range.to, crawlerSource });
    if (result.ok) setValues((v) => ({ ...v, [dim]: result.values }));
    else toast.error(result.error);
  }
  const labelOf = (dim: ExplorerDimension, value: string) => valueLabel(dim, value, values[dim]?.find((v) => v.value === value)?.label);
  const replace = (dim: ExplorerDimension, next: ExplorerFilter | null) => {
    const others = filters.filter((f) => f.dim !== dim);
    onChange(next ? [...others, next] : others);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {filters.map((f) => {
        const dim = f.dim as ExplorerDimension;
        return (
          <span key={f.dim} className={cn("inline-flex h-7 max-w-full items-center rounded-md border border-input bg-card text-sm", !dims.includes(dim) && "opacity-60")}>
            <Popover onOpenChange={(o) => o && void load(dim)}>
              <PopoverTrigger className="flex h-full min-w-0 items-center gap-1 rounded-l-md pr-1 pl-2.5 hover:bg-muted" aria-label={`Edit the ${DIMENSION_INFO[f.dim].label} filter`}>
                <span className="shrink-0 text-muted-foreground">
                  {DIMENSION_INFO[f.dim].label}
                  {f.op === "not_in" ? " is not" : ""}:
                </span>
                <span className="truncate font-medium">{f.values.map((v) => labelOf(dim, v)).join(", ")}</span>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 p-0">
                <FilterEditor dim={dim} initial={f} values={values[dim]} onApply={(next) => replace(dim, next)} />
              </PopoverContent>
            </Popover>
            <button
              type="button"
              onClick={() => replace(dim, null)}
              aria-label={`Remove the ${DIMENSION_INFO[f.dim].label} filter`}
              className="flex size-7 shrink-0 items-center justify-center rounded-r-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </span>
        );
      })}
      {unused.length > 0 && (
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setAdding(null);
          }}
        >
          <PopoverTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
            <Plus />
            Filter
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-0">
            {adding ? (
              <FilterEditor
                dim={adding}
                values={values[adding]}
                onApply={(next) => {
                  setOpen(false);
                  setAdding(null);
                  if (next) replace(next.dim as ExplorerDimension, next);
                }}
              />
            ) : (
              <Command>
                <CommandInput placeholder="Filter by…" />
                <CommandList>
                  <CommandEmpty>No more filters for these metrics.</CommandEmpty>
                  <CommandGroup>
                    {unused.map((d) => (
                      <CommandItem
                        key={d}
                        value={DIMENSION_INFO[d].label}
                        onSelect={() => {
                          setAdding(d);
                          void load(d);
                        }}
                      >
                        {DIMENSION_INFO[d].label}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            )}
          </PopoverContent>
        </Popover>
      )}
      {filters.length === 0 && unused.length === 0 && <span className="text-xs text-muted-foreground">These metrics have no other dimensions to filter by.</span>}
    </div>
  );
}

function FilterEditor({
  dim,
  initial,
  values,
  onApply,
}: {
  dim: ExplorerDimension;
  initial?: ExplorerFilter;
  values: FacetValue[] | undefined;
  onApply: (filter: ExplorerFilter | null) => void;
}) {
  const [op, setOp] = useState<ExplorerFilter["op"]>(initial?.op ?? "in");
  const [picked, setPicked] = useState<string[]>(initial?.values ?? []);
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));
  // Values already in the filter stay listed even when the range no longer has them.
  const listed = [...(values ?? []), ...picked.filter((v) => !values?.some((x) => x.value === v)).map((v) => ({ value: v, label: valueLabel(dim, v), count: 0 }))];

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-2.5 py-2">
        <span className="text-sm font-medium">{DIMENSION_INFO[dim].label}</span>
        <ToggleGroup value={[op]} onValueChange={(v: string[]) => v[0] && setOp(v[0] as ExplorerFilter["op"])} variant="outline" size="sm" spacing={0} aria-label="Match">
          <ToggleGroupItem value="in">is</ToggleGroupItem>
          <ToggleGroupItem value="not_in">is not</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <Command>
        <CommandInput placeholder={`Find ${DIMENSION_INFO[dim].plural}…`} />
        <CommandList>
          <CommandEmpty>{values ? "Nothing in this range." : "Loading…"}</CommandEmpty>
          <CommandGroup>
            {listed.map((v) => (
              <CommandItem key={v.value} value={`${v.label} ${v.value}`} onSelect={() => toggle(v.value)}>
                <span
                  aria-hidden
                  className={cn("flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input", picked.includes(v.value) && "border-primary bg-primary text-primary-foreground")}
                >
                  {picked.includes(v.value) && <Check className="size-3" />}
                </span>
                <span className="truncate">{valueLabel(dim, v.value, v.label !== v.value ? v.label : undefined)}</span>
                {picked.includes(v.value) && <span className="sr-only">(selected)</span>}
                {v.count > 0 && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{formatCount(v.count, { compact: true })}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
      <div className="flex justify-end gap-2 border-t p-2">
        {initial && (
          <Button variant="ghost" size="sm" onClick={() => onApply(null)}>
            Remove
          </Button>
        )}
        <Button size="sm" disabled={!picked.length} onClick={() => onApply({ dim, op, values: picked })}>
          Apply
        </Button>
      </div>
    </div>
  );
}
