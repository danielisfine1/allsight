"use client";

import { useState } from "react";
import type { DateRange } from "react-day-picker";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { formatRange } from "@/lib/format";
import { RANGE_PRESETS, rangeLabel, type RangeParam, type ResolvedRange } from "@/lib/url-state";
import { cn } from "@/lib/utils";

// Date range first in the control bar (03 §6.1): presets, a calendar for a
// custom range, the site's timezone named, and "Include today (partial)".

function toDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function toIso(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function DateRangePicker({
  range,
  resolved,
  includeToday,
  today,
  timezone,
  onChange,
}: {
  range: RangeParam;
  resolved: ResolvedRange;
  includeToday: boolean;
  today: string;
  timezone: string;
  onChange: (patch: { range?: RangeParam; today?: boolean; todayExplicit?: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>();
  const selectedPreset = "preset" in range ? range.preset : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setDraft({ from: toDate(resolved.from), to: toDate(resolved.to) });
      }}
    >
      <PopoverTrigger render={<Button variant="outline" size="sm" className="font-normal" />} aria-keyshortcuts="r">
        <CalendarDays className="text-muted-foreground" />
        <span className="font-medium">{rangeLabel(range, resolved)}</span>
        {"preset" in range && <span className="hidden text-muted-foreground lg:inline">{formatRange(resolved.from, resolved.to)}</span>}
        <ChevronDown className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto gap-0 p-0">
        <div className="flex flex-col sm:flex-row">
          <ul aria-label="Preset ranges" className="flex flex-col gap-px border-b p-1.5 sm:w-44 sm:border-r sm:border-b-0">
            {RANGE_PRESETS.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={selectedPreset === p.id}
                  onClick={() => {
                    setOpen(false);
                    onChange({ range: { preset: p.id } });
                  }}
                  className={cn(
                    "flex h-7 w-full items-center rounded-md px-2 text-left text-sm hover:bg-muted",
                    selectedPreset === p.id && "bg-muted font-medium",
                  )}
                >
                  {p.label}
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-col p-2">
            <p className="px-2 pt-1 text-xs font-medium text-muted-foreground">Custom range</p>
            <Calendar
              mode="range"
              numberOfMonths={2}
              defaultMonth={toDate(resolved.to)}
              selected={draft}
              onSelect={setDraft}
              disabled={{ after: toDate(today) }}
              className="bg-transparent"
            />
            <div className="flex items-center justify-end gap-2 px-2">
              <span className="mr-auto text-xs text-muted-foreground tabular-nums">
                {draft?.from && draft?.to ? formatRange(toIso(draft.from), toIso(draft.to)) : "Pick a start and an end day"}
              </span>
              <Button
                size="sm"
                disabled={!draft?.from || !draft?.to}
                onClick={() => {
                  if (!draft?.from || !draft.to) return;
                  setOpen(false);
                  onChange({ range: { from: toIso(draft.from), to: toIso(draft.to) } });
                }}
              >
                Apply
              </Button>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-3 py-2 text-xs text-muted-foreground">
          <span>Times in {timezone.replace("_", " ")} (site timezone)</span>
          <span className="flex items-center gap-2">
            <Switch id="include-today" checked={includeToday} onCheckedChange={(checked) => onChange({ today: checked, todayExplicit: true })} />
            <Label htmlFor="include-today" className="text-xs font-normal text-foreground">
              Include today (partial)
            </Label>
          </span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
