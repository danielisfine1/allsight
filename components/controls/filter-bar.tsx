"use client";

import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FILTER_DIMENSIONS, PLATFORMS } from "@/lib/data/catalog";
import type { FacetValue, Filter, FilterDimension, PlatformId } from "@/lib/data/types";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// Filters as removable chips plus "+ Filter" (03 §6.1): pick a dimension,
// then values with their counts (from the facet endpoint, so a value that
// would return nothing is never offered), "is" or "is not". "Clear all"
// keeps the range.

export function FilterBar({
  filters,
  dims,
  facets,
  onChange,
}: {
  filters: Filter[];
  dims: FilterDimension[];
  facets: Partial<Record<FilterDimension, FacetValue[]>>;
  onChange: (filters: Filter[]) => void;
}) {
  const [adding, setAdding] = useState<FilterDimension | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const unused = dims.filter((d) => !filters.some((f) => f.dim === d));
  const labelOf = (dim: FilterDimension, value: string) =>
    facets[dim]?.find((f) => f.value === value)?.label ?? (dim === "platform" && value in PLATFORMS ? PLATFORMS[value as PlatformId].name : value);

  function replace(dim: FilterDimension, next: Filter | null) {
    const others = filters.filter((f) => f.dim !== dim);
    onChange(next ? [...others, next] : others);
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {filters.map((f) => (
        <span key={f.dim} className="inline-flex h-7 items-center rounded-md border border-input bg-card text-sm">
          <Popover>
            <PopoverTrigger className="flex h-full items-center gap-1 rounded-l-md pr-1 pl-2.5 hover:bg-muted" aria-label={`Edit the ${FILTER_DIMENSIONS[f.dim].label} filter`}>
              <span className="text-muted-foreground">
                {FILTER_DIMENSIONS[f.dim].label}
                {f.op === "not_in" ? " is not" : ""}:
              </span>
              <span className="max-w-48 truncate font-medium">{f.values.map((v) => labelOf(f.dim, v)).join(", ")}</span>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-0">
              <FilterEditor dim={f.dim} initial={f} values={facets[f.dim] ?? []} onApply={(next) => replace(f.dim, next)} />
            </PopoverContent>
          </Popover>
          <button
            type="button"
            onClick={() => replace(f.dim, null)}
            aria-label={`Remove the ${FILTER_DIMENSIONS[f.dim].label} filter`}
            className="flex size-7 items-center justify-center rounded-r-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </span>
      ))}

      {unused.length > 0 && (
        <Popover
          open={addOpen}
          onOpenChange={(open) => {
            setAddOpen(open);
            if (!open) setAdding(null);
          }}
        >
          <PopoverTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />} aria-keyshortcuts="f">
            <Plus />
            Filter
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-0">
            {adding ? (
              <FilterEditor
                dim={adding}
                values={facets[adding] ?? []}
                onApply={(next) => {
                  setAddOpen(false);
                  setAdding(null);
                  if (next) replace(next.dim, next);
                }}
              />
            ) : (
              <Command>
                <CommandInput placeholder="Filter by…" />
                <CommandList>
                  <CommandEmpty>No more filters here.</CommandEmpty>
                  <CommandGroup>
                    {unused.map((d) => (
                      <CommandItem key={d} value={FILTER_DIMENSIONS[d].label} onSelect={() => setAdding(d)}>
                        {FILTER_DIMENSIONS[d].label}
                        <span className="ml-auto text-xs text-muted-foreground">{facets[d]?.length ?? 0}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            )}
          </PopoverContent>
        </Popover>
      )}

      {filters.length > 0 && (
        <Button variant="link" size="sm" className="px-1 text-muted-foreground" onClick={() => onChange([])}>
          Clear all
        </Button>
      )}
    </div>
  );
}

function FilterEditor({
  dim,
  initial,
  values,
  onApply,
}: {
  dim: FilterDimension;
  initial?: Filter;
  values: FacetValue[];
  onApply: (filter: Filter | null) => void;
}) {
  const [op, setOp] = useState<Filter["op"]>(initial?.op ?? "in");
  const [picked, setPicked] = useState<string[]>(initial?.values ?? []);
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-2.5 py-2">
        <span className="text-sm font-medium">{FILTER_DIMENSIONS[dim].label}</span>
        <ToggleGroup value={[op]} onValueChange={(v: string[]) => v[0] && setOp(v[0] as Filter["op"])} variant="outline" size="sm" spacing={0} aria-label="Match">
          <ToggleGroupItem value="in">is</ToggleGroupItem>
          <ToggleGroupItem value="not_in">is not</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <Command>
        <CommandInput placeholder={`Find ${FILTER_DIMENSIONS[dim].plural}…`} />
        <CommandList>
          <CommandEmpty>Nothing in this range.</CommandEmpty>
          <CommandGroup>
            {values.map((v) => (
              <CommandItem key={v.value} value={`${v.label} ${v.value}`} onSelect={() => toggle(v.value)}>
                <span
                  aria-hidden
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
                    picked.includes(v.value) && "border-primary bg-primary text-primary-foreground",
                  )}
                >
                  {picked.includes(v.value) && <Check className="size-3" />}
                </span>
                <span className="truncate">{v.label}</span>
                {picked.includes(v.value) && <span className="sr-only">(selected)</span>}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">{formatCount(v.count, { compact: true })}</span>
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
