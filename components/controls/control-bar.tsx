"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePending } from "@/components/pending";
import type { FacetValue, FilterDimension, SourceStatus } from "@/lib/data/types";
import { compareLabel, hrefWith, type CompareParam, type ResolvedRange, type ViewState } from "@/lib/url-state";
import { DateRangePicker } from "./date-range-picker";
import { FilterBar } from "./filter-bar";
import { Freshness } from "./freshness";

// Row 2 of the top bar (03 §6.1): date range first, then compare, then
// filters; freshness on the right. Everything it changes goes into the URL, so
// a reload, Back / Forward and a pasted link all show the same view.

const COMPARE_OPTIONS: { value: Exclude<CompareParam, object>; label: string }[] = [
  { value: "prev", label: compareLabel("prev") },
  { value: "yoy", label: compareLabel("yoy") },
  { value: "off", label: compareLabel("off") },
];

export function ControlBar({
  state,
  resolved,
  today,
  timezone,
  dims,
  facets,
  sources,
}: {
  state: ViewState;
  resolved: ResolvedRange;
  today: string;
  timezone: string;
  dims: FilterDimension[];
  facets: Partial<Record<FilterDimension, FacetValue[]>>;
  sources: SourceStatus[];
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const update = (patch: Partial<ViewState>) => navigate(hrefWith(pathname, new URLSearchParams(search), patch));
  const cmp = typeof state.cmp === "string" ? state.cmp : "custom";

  return (
    <div className="sticky top-12 z-20 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background/95 px-4 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:px-6">
      <DateRangePicker
        range={state.range}
        resolved={resolved}
        includeToday={state.today}
        today={today}
        timezone={timezone}
        onChange={(patch) => update(patch)}
      />
      <Select
        value={cmp}
        items={[...COMPARE_OPTIONS, ...(cmp === "custom" ? [{ value: "custom", label: compareLabel(state.cmp) }] : [])]}
        onValueChange={(value) => value && value !== "custom" && update({ cmp: value as CompareParam })}
      >
        <SelectTrigger size="sm" aria-label="Compare with" aria-keyshortcuts="c">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {COMPARE_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FilterBar filters={state.filters} dims={dims} facets={facets} onChange={(filters) => update({ filters })} />
      <div className="ml-auto">
        <Freshness sources={sources} />
      </div>
    </div>
  );
}
