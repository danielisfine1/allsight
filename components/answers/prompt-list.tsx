"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Archive, ArchiveRestore, Ban, Import, Loader2, MoreHorizontal, Pause, Pencil, Play, Plus, Search, Sparkles, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { SimpleSelect } from "@/components/forms/simple-select";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { Sparkline } from "@/components/metrics/sparkline";
import { changePromptStatus, estimateRun, runNow } from "@/app/actions/prompts";
import type { CostEstimate, Engine, Market, PromptGroup, PromptList, PromptRow, PromptStatus } from "@/lib/data/types";
import { formatAgo, formatDate, formatPercent, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PromptDialog } from "./prompt-dialog";
import { RunDots } from "./run-dots";

// Answers → Prompts (W4, 08 §2): results and management in one list. Groups
// on the left; per prompt and engine a run strip of the last ten runs, the
// range's k of n, the trend; create, edit, pause, archive and run now (the
// cost shown first), one prompt or many.

type Ref = { org: string; host: string };

export function PromptListView({
  list,
  rows,
  siteRef,
  siteBase,
  timezone,
  defaultMarket,
  counts,
  planManaged = false,
}: {
  /** A billing service sets the limits (allsight.io): no dollar budget or prompt cap here. */
  planManaged?: boolean;
  list: Omit<PromptList, "prompts">;
  rows: PromptRow[];
  siteRef: Ref;
  siteBase: string;
  timezone: string;
  defaultMarket: Market;
  counts: { all: number; archived: number; ungrouped: number };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<{ open: boolean; edit: PromptRow | null; key: number }>({ open: false, edit: null, key: 0 });
  const [running, setRunning] = useState<string[] | null>(null);
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState(search.get("q") ?? "");
  const engines = Object.fromEntries(list.engines.map((e) => [e.id, e]));
  const anyPending = rows.some((r) => r.pending && r.pending.done < r.pending.total);

  // While runs are in flight, refresh every two seconds so results land live (contract §14 polling).
  useEffect(() => {
    if (!anyPending) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [anyPending, router]);

  function go(patch: Record<string, string | null>) {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    const query = next.toString();
    router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  function setStatus(ids: string[], status: PromptStatus) {
    startTransition(async () => {
      const result = await changePromptStatus(siteRef, ids, status);
      if (!result.ok) return void toast.error(result.error);
      setSelected(new Set());
      const word = status === "active" ? "Resumed" : status === "paused" ? "Paused" : "Archived";
      toast.success(`${word} ${result.changed} prompt${result.changed === 1 ? "" : "s"}.${status === "archived" ? " Their history is kept." : ""}`, {
        action:
          status === "active"
            ? undefined
            : {
                label: "Undo",
                onClick: async () => {
                  await changePromptStatus(siteRef, ids, "active");
                  router.refresh();
                },
              },
      });
    });
  }

  const currentGroup = search.get("group");
  const status = search.get("status") ?? "current";
  const spent = list.budget.capUsd ? list.budget.spentUsd / list.budget.capUsd : 0;

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)]">
      <nav aria-label="Prompt groups" className="flex flex-col gap-0.5 text-sm">
        <GroupLink label="All prompts" count={counts.all} active={!currentGroup && status !== "archived"} onClick={() => go({ group: null, status: null })} />
        {list.groups.map((g) => (
          <GroupLink key={g.id} label={g.name} count={g.count} active={currentGroup === g.id} onClick={() => go({ group: g.id, status: null })} />
        ))}
        {counts.ungrouped > 0 && <GroupLink label="Ungrouped" count={counts.ungrouped} active={currentGroup === "none"} onClick={() => go({ group: "none", status: null })} />}
        <GroupLink label="Archived" count={counts.archived} active={status === "archived"} onClick={() => go({ group: null, status: "archived" })} />
      </nav>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              go({ q: q.trim() || null });
            }}
            className="relative"
          >
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search prompts…" aria-label="Search prompts" className="h-8 w-56 pl-8" />
          </form>
          {status !== "archived" && (
            <SimpleSelect
              value={status === "current" ? "current" : status}
              options={[
                { value: "current", label: "Active and paused" },
                { value: "active", label: "Active" },
                { value: "paused", label: "Paused" },
              ]}
              onChange={(s) => go({ status: s === "current" ? null : s })}
              label="Status"
              size="sm"
            />
          )}
          <SimpleSelect
            value={search.get("origin") ?? "any"}
            options={[
              { value: "any", label: "Any origin" },
              { value: "user", label: "Written by people" },
              { value: "ai_generated", label: "✦ AI-generated" },
            ]}
            onChange={(o) => go({ origin: o === "any" ? null : o })}
            label="Origin"
            size="sm"
          />
          <div className="ml-auto">
            <Button size="sm" onClick={() => setDialog((d) => ({ open: true, edit: null, key: d.key + 1 }))} disabled={list.limit.active >= list.limit.max}>
              <Plus />
              New prompt
            </Button>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">
            {counts.all === 0 ? (
              <div className="flex flex-col items-center gap-3">
                <p className="text-base font-medium text-foreground">Add the questions your customers ask AI assistants.</p>
                <p>
                  AllSight asks each one through {list.engines.filter((e) => e.status === "active").map((e) => e.label.split(" · ")[0]).join(", ")}, and shows whether the answers name
                  and cite you.
                </p>
                <Button size="sm" onClick={() => setDialog((d) => ({ open: true, edit: null, key: d.key + 1 }))}>
                  <Plus />
                  Add a prompt
                </Button>
              </div>
            ) : (
              <p>
                No prompts match these filters.{" "}
                <button type="button" className="underline underline-offset-4" onClick={() => go({ group: null, status: null, q: null, origin: null })}>
                  Clear them
                </button>
              </p>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full min-w-[920px] text-sm">
              <caption className="sr-only">Prompts with their results per engine: last ten runs, mentions and citations in the range</caption>
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-10 px-3 py-2.5">
                    <Checkbox
                      checked={selected.size > 0 && selected.size === rows.length}
                      indeterminate={selected.size > 0 && selected.size < rows.length}
                      onCheckedChange={(on) => setSelected(on ? new Set(rows.map((r) => r.id)) : new Set())}
                      aria-label="Select all prompts shown"
                    />
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Prompt</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Engine</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Mentioned · last 10 runs</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">In the range</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Trend</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Last run</th>
                  <th scope="col" className="w-10 px-3 py-2.5">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              {rows.map((row) => (
                <PromptRowGroup
                  key={row.id}
                  row={row}
                  engines={engines}
                  groups={list.groups}
                  siteBase={siteBase}
                  timezone={timezone}
                  selected={selected.has(row.id)}
                  onSelect={(on) => setSelected((s) => (on ? new Set(s).add(row.id) : new Set([...s].filter((x) => x !== row.id))))}
                  onEdit={() => setDialog((d) => ({ open: true, edit: row, key: d.key + 1 }))}
                  onRun={() => setRunning([row.id])}
                  onStatus={(st) => setStatus([row.id], st)}
                />
              ))}
            </table>
          </div>
        )}

        {selected.size > 0 && (
          <div role="region" aria-label="Selected prompts" className="sticky bottom-3 z-10 flex flex-wrap items-center gap-2 self-start rounded-lg border bg-popover px-3 py-2 shadow-md">
            <span className="text-sm">{selected.size} selected</span>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setStatus([...selected], "paused")}>
              <Pause />
              Pause
            </Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setStatus([...selected], "active")}>
              <Play />
              Resume
            </Button>
            <Button size="sm" disabled={pending} onClick={() => setRunning([...selected])}>
              <Zap />
              Run now…
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setStatus([...selected], "archived")}>
              <Archive />
              Archive
            </Button>
          </div>
        )}

        <footer className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {!planManaged && (
              <>
            <span className="font-medium">Budget this month</span>
            <Progress value={Math.min(100, spent * 100)} aria-label="Share of this month's AI budget spent" className="w-48 gap-0" />
            <span className="text-muted-foreground tabular-nums">
              ${list.budget.spentUsd.toFixed(2)} of ${list.budget.capUsd.toFixed(0)} {spent >= 0.8 && "· close to the cap: runs stop at 100 %"}
            </span>
              </>
            )}
            <span className="text-muted-foreground" suppressHydrationWarning>
              {list.nextRunAt ? `Next scheduled run: ${dayWord(list.nextRunAt, timezone)} ${formatTime(list.nextRunAt, timezone)} (site time)` : "No scheduled runs: prompts run when you press Run now"}
            </span>
            <span className="text-muted-foreground tabular-nums">
              {planManaged ? `${list.limit.active} active prompts` : `${list.limit.active} of ${list.limit.max} active prompts`}
            </span>
          </div>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {list.engines
              .filter((e) => e.status !== "active")
              .map((e) => (
                <li key={e.id} className="flex items-start gap-1.5">
                  {e.status === "provider_terms" ? <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <Import aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                  {e.note}
                </li>
              ))}
          </ul>
        </footer>
      </div>

      <PromptDialog
        key={dialog.key}
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        siteRef={siteRef}
        groups={list.groups}
        engines={list.engines}
        existing={rows.map((r) => ({ id: r.id, text: r.text }))}
        edit={dialog.edit}
        defaultMarket={defaultMarket}
      />
      <RunNowDialog
        ids={running}
        siteRef={siteRef}
        onClose={() => setRunning(null)}
        onDone={() => {
          setSelected(new Set());
          setRunning(null);
        }}
      />
    </div>
  );
}

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "today", "tomorrow" or a date, in the site's calendar. */
function dayWord(at: string, timezone: string): string {
  const local = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(d);
  const day = local(new Date(at));
  const today = local(new Date());
  const tomorrow = local(new Date(Date.now() + 86_400_000));
  return day === today ? "today" : day === tomorrow ? "tomorrow" : formatDate(day);
}

function GroupLink({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn("flex items-center justify-between rounded-md px-2.5 py-1.5 text-left hover:bg-muted", active && "bg-muted font-medium")}
    >
      <span className="truncate">{label}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
}

function PromptRowGroup({
  row,
  engines,
  groups,
  siteBase,
  timezone,
  selected,
  onSelect,
  onEdit,
  onRun,
  onStatus,
}: {
  row: PromptRow;
  engines: Record<string, Engine>;
  groups: PromptGroup[];
  siteBase: string;
  timezone: string;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onEdit: () => void;
  onRun: () => void;
  onStatus: (status: PromptStatus) => void;
}) {
  const results = row.status === "active" || row.results.some((r) => r.mention.n) ? row.results : [];
  const span = Math.max(1, results.length);
  const group = groups.find((g) => g.id === row.groupId);
  const since = row.statusSince ? formatDate(row.statusSince.slice(0, 10)) : "";
  const prompt = (
    <>
      <td rowSpan={span} className="px-3 py-2.5 align-top">
        <Checkbox checked={selected} onCheckedChange={(on) => onSelect(on === true)} aria-label={`Select “${row.text}”`} />
      </td>
      <th scope="rowgroup" rowSpan={span} className="max-w-72 px-3 py-2.5 text-left align-top font-normal">
        <div className="flex flex-col gap-1">
          <span className="font-medium">
            {row.status === "paused" && <Pause aria-label="Paused" className="mr-1 inline size-3.5 text-muted-foreground" />}
            <Link href={`${siteBase}/answers/prompts/${row.id}`} className="underline-offset-4 hover:underline">
              {row.text}
            </Link>
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {group && <span>{group.name}</span>}
            {row.version > 1 && <span className="rounded border px-1">v{row.version}</span>}
            {row.origin === "ai_generated" && (
              <span className="inline-flex items-center gap-0.5 text-ai-generated">
                <Sparkles aria-hidden className="size-3" />
                AI-generated
              </span>
            )}
            {row.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
            <span>
              · {row.schedule.cadence === "daily" ? "Daily" : `Weekly on ${WEEKDAY_NAMES[(row.schedule.weekday ?? 1) - 1]}`}, {row.schedule.samplesPerSlot} run
              {row.schedule.samplesPerSlot === 1 ? "" : "s"}
              {row.schedule.importance === "extended" ? " (extended)" : ""} · {row.market.country}
            </span>
            {row.status === "active" && row.nextRunAt && (
              <span suppressHydrationWarning>
                · next run {dayWord(row.nextRunAt, timezone)} {formatTime(row.nextRunAt, timezone)}
              </span>
            )}
          </span>
          {row.status === "paused" && <span className="text-xs text-muted-foreground">Paused {since}. Paused days show as gaps, not zeros.</span>}
          {row.status === "archived" && <span className="text-xs text-muted-foreground">Archived {since}. History kept.</span>}
          {row.pending && row.pending.done < row.pending.total && (
            <span role="status" className="inline-flex items-center gap-1 text-xs text-accent-brand">
              <Loader2 aria-hidden className="size-3 animate-spin" />
              Running… {row.pending.done} of {row.pending.total} runs done
            </span>
          )}
        </div>
      </th>
    </>
  );
  const menu = (
    <td rowSpan={span} className="px-3 py-2.5 align-top">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for “${row.text}”`} />}>
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          {row.status !== "archived" && (
            <DropdownMenuItem onClick={onRun}>
              <Zap />
              Run now…
            </DropdownMenuItem>
          )}
          {row.status === "active" && (
            <DropdownMenuItem onClick={() => onStatus("paused")}>
              <Pause />
              Pause
            </DropdownMenuItem>
          )}
          {row.status === "paused" && (
            <DropdownMenuItem onClick={() => onStatus("active")}>
              <Play />
              Resume
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {row.status === "archived" ? (
            <DropdownMenuItem onClick={() => onStatus("active")}>
              <ArchiveRestore />
              Restore
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={() => onStatus("archived")}>
              <Archive />
              Archive
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </td>
  );

  if (!results.length) {
    return (
      <tbody className="border-b last:border-b-0">
        <tr className={cn(selected && "bg-accent-brand-wash/60")}>
          {prompt}
          <td colSpan={5} className="px-3 py-2.5 text-xs text-muted-foreground">
            {row.pending ? "Waiting for the first answers." : row.status === "archived" ? "Not running." : row.lastRunAt ? "No runs in this range yet." : "Hasn't run yet: Run now… gets its first answers."}
          </td>
          {menu}
        </tr>
      </tbody>
    );
  }

  return (
    <tbody className="border-b last:border-b-0">
      {results.map((r, i) => {
        const engine = engines[r.engineId];
        const name = engine?.label.split(" · ")[0] ?? r.engineId;
        const recentHits = r.recent.filter((d) => d.status === "succeeded" && d.mentioned).length;
        const recentDone = r.recent.filter((d) => d.status === "succeeded").length;
        const recentCited = r.recent.filter((d) => d.status === "succeeded" && d.cited).length;
        return (
          <tr key={r.engineId} className={cn("align-middle", selected && "bg-accent-brand-wash/60")}>
            {i === 0 && prompt}
            <td className="px-3 py-1.5 text-xs whitespace-nowrap text-muted-foreground">{name}</td>
            <td className="px-3 py-1.5">
              <div className="flex items-center gap-2">
                <RunDots dots={r.recent} siteBase={siteBase} label={`Last ${r.recent.length} runs on ${name}`} timezone={timezone} />
                <span className="text-xs whitespace-nowrap tabular-nums">
                  {recentHits} of {recentDone}
                  {recentDone > 0 && recentDone < 5 && <span className="text-muted-foreground"> · few runs</span>}
                </span>
              </div>
            </td>
            <td className="px-3 py-1.5 text-xs whitespace-nowrap tabular-nums">
              {r.mention.n ? (
                <span className="flex flex-col">
                  <span>
                    Mentioned {r.mention.k}/{r.mention.n}
                    {r.mention.n >= 5 && <span className="text-muted-foreground"> ({formatPercent(r.mention.k / r.mention.n, { sampled: true })})</span>}
                  </span>
                  <span className="text-muted-foreground">
                    Cited {r.citation.k}/{r.citation.n} · last 10: {recentCited}
                  </span>
                </span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </td>
            <td className="px-3 py-1.5">
              <span className="flex items-center gap-1.5">
                {r.points.length > 1 && <Sparkline points={r.points} label={`${name} mention rate`} width={56} height={16} />}
                <DeltaPill delta={r.delta} unit="ratio" polarity="up_good" sampled />
              </span>
            </td>
            <td className="px-3 py-1.5 text-xs whitespace-nowrap text-muted-foreground" suppressHydrationWarning>
              {r.lastRunAt ? formatAgo(r.lastRunAt) : "—"}
            </td>
            {i === 0 && menu}
          </tr>
        );
      })}
    </tbody>
  );
}

export function RunNowDialog({ ids, siteRef, onClose, onDone }: { ids: string[] | null; siteRef: Ref; onClose: () => void; onDone: () => void }) {
  const [estimate, setEstimate] = useState<{ ids: string; value: CostEstimate | null; error?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const key = ids?.join(",") ?? "";

  useEffect(() => {
    if (!ids) return;
    let live = true;
    estimateRun(siteRef, ids).then((r) => live && setEstimate({ ids: key, value: r.ok ? r.estimate : null, error: r.ok ? undefined : r.error }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, [key]);
  const current = estimate?.ids === key ? estimate : null;
  const e = current?.value;
  const over = e ? e.usd > e.budgetLeftUsd : false;

  return (
    <Dialog open={!!ids} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Run {ids?.length === 1 ? "this prompt" : `${ids?.length ?? 0} prompts`} now?</DialogTitle>
          <DialogDescription>Each prompt runs once on each of its engines, through the providers&apos; APIs. Results land in a few seconds.</DialogDescription>
        </DialogHeader>
        <div aria-live="polite" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          {current?.error ? (
            <p className="text-destructive">{current.error}</p>
          ) : e ? (
            <>
              <p>
                {e.runs} run{e.runs === 1 ? "" : "s"} ≈ <span className="font-medium">${e.usd.toFixed(2)}</span>
              </p>
              <p className="text-xs text-muted-foreground">${e.budgetLeftUsd.toFixed(2)} of this month&apos;s budget is left.</p>
              {over && <p className="mt-1 text-xs text-destructive">That&apos;s more than the budget left. Run fewer prompts, or raise the budget.</p>}
            </>
          ) : (
            <p className="text-muted-foreground">Working out the cost…</p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!e || over || pending}
            onClick={() =>
              startTransition(async () => {
                const result = await runNow(siteRef, ids ?? []);
                if (!result.ok) return void toast.error(result.error);
                toast.success(`${result.runs} runs started. Results land in a few seconds.`);
                onDone();
              })
            }
          >
            <Zap />
            {e ? `Run now (≈ $${e.usd.toFixed(2)})` : "Run now"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
