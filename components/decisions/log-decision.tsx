"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useTransition } from "react";
import { ChevronRight, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { useShell } from "@/components/shell/shell-context";
import { promptOptions, removeDecision, saveDecision } from "@/app/actions/decisions";
import { DECISION_CATEGORIES, METRICS, PLATFORM_IDS, PLATFORMS } from "@/lib/data/catalog";
import type { Decision, DecisionAffects, DecisionCategory, DetectedChange, Organization, PlatformId, Site } from "@/lib/data/types";
import { addDays, timeIn, todayIn, type IsoDate } from "@/lib/dates";
import { formatDate } from "@/lib/format";
import { useZodForm } from "@/lib/use-zod-form";
import { decisionSchema, EXPECTED_METRICS, type DecisionForm } from "@/lib/validation";

// "Log a change" (07 §2): quick first (what, when, category, affects), more
// details expand in place. Opens from the decision rail's ghost "+", ⌘K, the
// `d` key, Decisions → New, a page ("Log a change for this page") and a
// detected change ("Log as decision"), with the date and scope pre-filled;
// a readiness check offers its fix with what to say pre-filled (suggested).

export type LogOptions = {
  date?: IsoDate;
  affects?: Partial<DecisionAffects>;
  detected?: DetectedChange;
  edit?: Decision;
  suggested?: { title: string; category: DecisionCategory; description?: string };
};

const LogContext = createContext<{ open: (options?: LogOptions) => void } | null>(null);

/** Null outside a site: there's nothing to log a change against. */
export function useLogDecision() {
  return useContext(LogContext);
}

export function LogDecisionProvider({ children }: { children: React.ReactNode }) {
  const { site, org } = useShell();
  const [state, setState] = useState<{ open: boolean; options: LogOptions; key: number }>({ open: false, options: {}, key: 0 });
  const open = useCallback((options: LogOptions = {}) => setState((s) => ({ open: true, options, key: s.key + 1 })), []);

  // `d` logs a change (03 §3.6), off while typing and after a `g` (that's "go to Decisions").
  const lastG = useRef(0);
  useEffect(() => {
    if (!site) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      if (event.key === "g") lastG.current = Date.now();
      if (event.key !== "d" || Date.now() - lastG.current < 1200) return;
      event.preventDefault();
      open();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [site, open]);

  return (
    <LogContext.Provider value={site ? { open } : null}>
      {children}
      {site && (
        <LogDecisionDialog
          key={state.key}
          site={site}
          org={org}
          open={state.open}
          options={state.options}
          onOpenChange={(next) => setState((s) => ({ ...s, open: next }))}
        />
      )}
    </LogContext.Provider>
  );
}

function localDate(at: string, timeZone: string): IsoDate {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

function initialForm(options: LogOptions, site: Site, today: IsoDate): DecisionForm {
  const tz = site.timezone;
  const { edit, detected } = options;
  if (edit) {
    return {
      title: edit.title,
      date: localDate(edit.occurredAt, tz),
      time: timeIn(edit.occurredAt, tz),
      category: edit.category,
      status: edit.status,
      urls: edit.affects.urls,
      platforms: edit.affects.platforms,
      prompts: edit.affects.prompts,
      endDate: edit.endAt ? localDate(edit.endAt, tz) : "",
      description: edit.description ?? "",
      expectedMetric: edit.expected?.metric ?? "",
      expectedDirection: edit.expected?.direction ?? "up",
      horizonDays: edit.expected?.horizonDays ?? 28,
      notes: edit.notes ?? "",
    };
  }
  const date = options.date ?? (detected ? localDate(detected.at, tz) : today);
  return {
    title: detected?.suggested.title ?? options.suggested?.title ?? "",
    date,
    time: options.date ? "12:00" : detected ? timeIn(detected.at, tz) : timeIn(new Date(), tz),
    category: (detected?.suggested.category ?? options.suggested?.category ?? "") as DecisionCategory,
    status: date > today ? "planned" : "done",
    urls: options.affects?.urls ?? detected?.affects.urls ?? [],
    platforms: options.affects?.platforms ?? detected?.affects.platforms ?? [],
    prompts: options.affects?.prompts ?? detected?.affects.prompts ?? [],
    endDate: "",
    description: detected ? `Detected by AllSight's daily robots.txt fetch:\n${detected.diff.map((d) => `${d.op} ${d.line}: ${d.text}`).join("\n")}` : (options.suggested?.description ?? ""),
    expectedMetric: "",
    expectedDirection: "up",
    horizonDays: 28,
    notes: "",
  };
}

const CATEGORY_OPTIONS = (Object.keys(DECISION_CATEGORIES) as DecisionCategory[]).map((c) => ({ value: c, label: DECISION_CATEGORIES[c] }));

function LogDecisionDialog({
  site,
  org,
  open,
  options,
  onOpenChange,
}: {
  site: Site;
  org: Organization;
  open: boolean;
  options: LogOptions;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const ref = { org: org.slug, host: site.primaryHost };
  const today = todayIn(site.timezone);
  const form = useZodForm(decisionSchema(today), initialForm(options, site, today));
  const v = form.values;
  const [more, setMore] = useState(!!options.edit);
  const [path, setPath] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);
  const [prompts, setPrompts] = useState<{ id: string; text: string }[] | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open || prompts) return;
    promptOptions(ref)
      .then(setPrompts)
      .catch(() => setPrompts([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, [open]);

  function addPath() {
    let value = path.trim();
    if (!value) return;
    try {
      if (/^https?:\/\//.test(value)) value = new URL(value).pathname;
    } catch {
      // fall through to the format check
    }
    if (!/^\/\S*$/.test(value)) {
      setPathError("Paths start with a slash, like /pricing, or end in one for a folder, like /blog/.");
      return;
    }
    form.set("urls", [...new Set([...v.urls, value])]);
    setPath("");
    setPathError(null);
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const data = form.submit();
    if (!data) {
      // Move focus to the first field that needs a look (and open More details if it's in there).
      const first = Object.keys(form.errors)[0]?.split(".")[0];
      if (first && ["status", "endDate", "description", "expectedMetric", "horizonDays", "notes"].includes(first)) setMore(true);
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    startTransition(async () => {
      const result = await saveDecision(ref, v, { decisionId: options.edit?.id, detectedChangeId: options.detected?.id });
      if (!result.ok) {
        if (result.fields) for (const [key, message] of Object.entries(result.fields)) form.setServerError(key, message);
        else toast.error(result.error);
        return;
      }
      onOpenChange(false);
      if (options.edit) {
        toast.success("Saved. The change history records what you edited.");
        return;
      }
      const decision = result.decision;
      toast.success(`Logged: ${decision.title}`, {
        description: "It's now on every chart it's about.",
        action: {
          label: "Undo",
          onClick: async () => {
            await removeDecision(ref, decision.id);
            router.refresh();
          },
        },
      });
    });
  }

  const scopeEmpty = !v.urls.length && !v.platforms.length && !v.prompts.length;
  const backdated = v.date && v.date < addDays(today, -30);
  const remainingPlatforms = PLATFORM_IDS.filter((p) => !v.platforms.includes(p));
  const promptText = (id: string) => prompts?.find((p) => p.id === id)?.text ?? id;
  const scopeWords = v.urls.length ? ` of ${v.urls.slice(0, 2).join(", ")}${v.urls.length > 2 ? "…" : ""}` : v.platforms.length ? ` from ${v.platforms.map((p) => PLATFORMS[p].name).join(", ")}` : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{options.edit ? "Edit decision" : options.detected ? "Log the detected change" : "Log a change"}</DialogTitle>
          <DialogDescription>
            {options.edit
              ? "Edits are kept in the decision's history."
              : "It appears on every chart it's about, and AllSight compares what happened before and after it."}
          </DialogDescription>
        </DialogHeader>
        <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormField id="title" label="What changed?" error={form.error("title")} description="A short sentence a client would understand.">
            <Input {...form.bind("title")} placeholder="Added FAQ schema to /pricing" autoComplete="off" autoFocus />
          </FormField>

          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <FormField id="date" label="When" error={form.error("date")} description={`Times are in ${site.timezone.replace("_", " ")} (site time).`}>
              <div className="flex gap-2">
                <Input type="date" {...form.bind("date")} max={v.status === "done" ? today : undefined} className="w-40" />
                <Input type="time" {...form.bind("time")} aria-label="Time" className="w-28" />
              </div>
            </FormField>
            <FormField id="category" label="Category" error={form.error("category")}>
              <SimpleSelect
                id="category"
                value={v.category}
                options={CATEGORY_OPTIONS}
                onChange={(c) => form.set("category", c)}
                onBlur={() => form.touch("category")}
                placeholder="Pick a category"
                invalid={!!form.error("category")}
                describedBy={form.error("category") ? "category-error" : undefined}
                className="w-full sm:w-56"
              />
            </FormField>
          </div>
          {form.error("time") && <p className="-mt-2 text-xs text-destructive">{form.error("time")}</p>}
          {backdated && <p className="-mt-2 text-xs text-muted-foreground">Backdated: it will be marked as logged on {formatDate(today, { year: true })}.</p>}

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium">Affects</legend>
            {!scopeEmpty && (
              <ul aria-label="What it affects" className="flex flex-wrap gap-1.5">
                {v.urls.map((u) => (
                  <Chip key={u} label={u} onRemove={() => form.set("urls", v.urls.filter((x) => x !== u))} />
                ))}
                {v.platforms.map((p) => (
                  <Chip key={p} label={PLATFORMS[p].name} onRemove={() => form.set("platforms", v.platforms.filter((x) => x !== p))} />
                ))}
                {v.prompts.map((id) => (
                  <Chip key={id} label={`“${promptText(id)}”`} onRemove={() => form.set("prompts", v.prompts.filter((x) => x !== id))} />
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <div className="flex min-w-56 flex-1 gap-1.5">
                <Input
                  id="add-path"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value);
                    setPathError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addPath();
                    }
                  }}
                  placeholder="/pricing or /blog/"
                  aria-label="Add a page or folder"
                  aria-invalid={pathError ? true : undefined}
                  aria-describedby={pathError ? "add-path-error" : undefined}
                />
                <Button type="button" variant="outline" onClick={addPath}>
                  Add
                </Button>
              </div>
              <SimpleSelect<PlatformId>
                value=""
                options={remainingPlatforms.map((p) => ({ value: p, label: PLATFORMS[p].name }))}
                onChange={(p) => form.set("platforms", [...v.platforms, p])}
                placeholder="Add a platform"
                label="Add a platform"
              />
              {prompts && prompts.length > 0 && (
                <SimpleSelect
                  value=""
                  options={prompts.filter((p) => !v.prompts.includes(p.id)).map((p) => ({ value: p.id, label: p.text }))}
                  onChange={(id) => form.set("prompts", [...v.prompts, id])}
                  placeholder="Add a prompt"
                  label="Add a prompt"
                  className="max-w-56"
                />
              )}
            </div>
            {pathError && (
              <p id="add-path-error" role="alert" className="text-xs text-destructive">
                {pathError}
              </p>
            )}
            {form.error("urls") && <p className="text-xs text-destructive">{form.error("urls")}</p>}
            <p className="text-xs text-muted-foreground">
              {scopeEmpty
                ? "Whole site. Without affected pages or prompts, AllSight can only compare the whole site."
                : "Charts about these pages, platforms or prompts show it at full strength; others show it faint."}
            </p>
          </fieldset>

          <Collapsible open={more} onOpenChange={setMore}>
            <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-sm font-medium">
              <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]:rotate-90" />
              More details
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span id="status-label" className="text-sm font-medium">
                  Status
                </span>
                <ToggleGroup
                  aria-labelledby="status-label"
                  value={[v.status]}
                  onValueChange={(next: string[]) => next[0] && form.set("status", next[0] as DecisionForm["status"])}
                  variant="outline"
                  size="sm"
                  spacing={0}
                >
                  <ToggleGroupItem value="planned">Planned</ToggleGroupItem>
                  <ToggleGroupItem value="done">Done</ToggleGroupItem>
                  <ToggleGroupItem value="reverted">Reverted</ToggleGroupItem>
                </ToggleGroup>
              </div>
              <FormField id="endDate" label="Until" optional error={form.error("endDate")} description="For a rollout over several days: it draws as a bar on the rail.">
                <Input type="date" {...form.bind("endDate")} min={v.date} className="w-40" />
              </FormField>
              <FormField id="description" label="Description" optional error={form.error("description")}>
                <Textarea {...form.bind("description")} rows={3} />
              </FormField>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1 text-sm font-medium">
                  Expected outcome <span className="font-normal text-muted-foreground">(optional)</span>
                </legend>
                <div className="flex flex-wrap items-center gap-2">
                  <SimpleSelect
                    value={v.expectedMetric}
                    options={[{ value: "none", label: "No expectation" }, ...EXPECTED_METRICS]}
                    onChange={(m) => form.set("expectedMetric", m === "none" ? "" : (m as DecisionForm["expectedMetric"]))}
                    placeholder="Pick a metric"
                    label="Metric"
                  />
                  <SimpleSelect
                    value={v.expectedDirection}
                    options={[
                      { value: "up", label: "to rise" },
                      { value: "down", label: "to fall" },
                      { value: "none", label: "not to change" },
                    ]}
                    onChange={(d) => form.set("expectedDirection", d)}
                    label="Direction"
                    className="min-w-32"
                  />
                  <span className="text-sm text-muted-foreground">within</span>
                  <Input
                    type="number"
                    min={7}
                    max={180}
                    value={v.horizonDays}
                    onChange={(e) => form.set("horizonDays", Number(e.target.value))}
                    onBlur={() => form.touch("horizonDays")}
                    aria-label="Days"
                    aria-invalid={form.error("horizonDays") ? true : undefined}
                    className="w-20"
                  />
                  <span className="text-sm text-muted-foreground">days</span>
                </div>
                {form.error("horizonDays") && <p className="text-xs text-destructive">{form.error("horizonDays")}</p>}
                {v.expectedMetric && (
                  <p className="text-xs text-muted-foreground">
                    Expect <span className="font-medium text-foreground">{METRICS[v.expectedMetric].label}</span>
                    {scopeWords} to {v.expectedDirection === "up" ? "rise" : v.expectedDirection === "down" ? "fall" : "stay the same"} within {v.horizonDays} days. This picks
                    the metric the assessment leads with.
                  </p>
                )}
              </fieldset>
              <FormField id="notes" label="Notes and links" optional error={form.error("notes")} description="A ticket, a pull request, who signed it off.">
                <Textarea {...form.bind("notes")} rows={2} />
              </FormField>
            </CollapsibleContent>
          </Collapsible>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : options.edit ? "Save changes" : "Log it"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <li className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs">
      <span className="truncate">{label}</span>
      <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground">
        <X className="size-3.5" />
      </button>
    </li>
  );
}
