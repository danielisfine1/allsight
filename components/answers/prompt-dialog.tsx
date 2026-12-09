"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Ban, Import } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { estimatePrompt, savePrompt } from "@/app/actions/prompts";
import type { CostEstimate, Engine, Market, PromptGroup, PromptRow } from "@/lib/data/types";
import { useZodForm } from "@/lib/use-zod-form";
import { promptSchema, type PromptForm } from "@/lib/validation";

// New prompt / edit prompt (08 §3.1, §4, §5): the cost and the precision a
// schedule buys are shown before saving; a wording change starts a new
// version; engines AllSight can't test are greyed with the reason (D3); the
// paid add-ons (D6) are offered but not ticked.

export const COUNTRIES = [
  { value: "ES", label: "Spain" },
  { value: "GB", label: "United Kingdom" },
  { value: "US", label: "United States" },
  { value: "IE", label: "Ireland" },
  { value: "FR", label: "France" },
  { value: "DE", label: "Germany" },
  { value: "IT", label: "Italy" },
  { value: "NL", label: "Netherlands" },
  { value: "MX", label: "Mexico" },
  { value: "CA", label: "Canada" },
];

export const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "it", label: "Italian" },
  { value: "nl", label: "Dutch" },
];

export const WEEKDAYS = [
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
  { value: "7", label: "Sunday" },
];

/** What an engine's choice means, where it isn't obvious (08 §1.1). */
export const ENGINE_HINTS: Record<string, string> = {
  "openai.chatlatest.search": "Moving alias: the model behind it changes when OpenAI updates ChatGPT.",
  "anthropic.sonnet.search": "Search can't be forced on Sonnet, so each run shows whether it searched the web.",
};

/** Runs a slot for each kind of prompt (D7). */
const RUNS: Record<"core" | "extended", number> = { core: 3, extended: 1 };

const normalise = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

export function PromptDialog({
  open,
  onOpenChange,
  siteRef,
  groups,
  engines,
  existing,
  edit,
  defaultMarket,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteRef: { org: string; host: string };
  groups: PromptGroup[];
  engines: Engine[];
  existing: { id: string; text: string }[];
  edit?: PromptRow | null;
  defaultMarket: Market;
}) {
  const active = engines.filter((e) => e.status === "active");
  const unavailable = engines.filter((e) => e.status !== "active");
  const initial: PromptForm = edit
    ? {
        text: edit.text,
        groupId: edit.groupId ?? "",
        tags: edit.tags.join(", "),
        engineIds: edit.engineIds,
        country: edit.market.country,
        language: edit.market.language,
        cadence: edit.schedule.cadence,
        weekday: edit.schedule.weekday ?? 1,
        importance: edit.schedule.importance ?? (edit.schedule.samplesPerSlot === 1 ? "extended" : "core"),
        samplesPerSlot: edit.schedule.samplesPerSlot,
      }
    : {
        text: "",
        groupId: "",
        tags: "",
        engineIds: active.filter((e) => !e.addOn).map((e) => e.id),
        country: defaultMarket.country,
        language: defaultMarket.language,
        cadence: "daily",
        weekday: 1,
        importance: "core",
        samplesPerSlot: 3,
      };
  const form = useZodForm(promptSchema, initial);
  const v = form.values;
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      estimatePrompt(siteRef, v.engineIds, v.cadence, v.samplesPerSlot).then(setEstimate);
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-estimate when the schedule changes
  }, [open, v.engineIds.join(","), v.cadence, v.samplesPerSlot]);

  const duplicate = useMemo(() => {
    const n = normalise(v.text);
    if (n.length < 8) return null;
    return existing.find((p) => p.id !== edit?.id && (normalise(p.text) === n || (n.length > 12 && (normalise(p.text).includes(n) || n.includes(normalise(p.text)))))) ?? null;
  }, [v.text, existing, edit?.id]);
  const reworded = edit && v.text.trim() !== edit.text;

  function submit(runNow: boolean) {
    const data = form.submit();
    if (!data) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    startTransition(async () => {
      const result = await savePrompt(siteRef, v, { promptId: edit?.id, runNow });
      if (!result.ok) {
        if (result.fields) for (const [key, message] of Object.entries(result.fields)) form.setServerError(key, message);
        else toast.error(result.error);
        return;
      }
      onOpenChange(false);
      toast.success(
        edit
          ? reworded
            ? `Saved as version ${edit.version + 1}. Charts mark the change.`
            : "Saved."
          : runNow
            ? "Prompt added. Its first answers land in a few seconds; then it runs on its schedule."
            : "Prompt added. It runs on its schedule, starting within the hour.",
      );
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{edit ? "Edit prompt" : "New prompt"}</DialogTitle>
          <DialogDescription>A question your customers ask AI assistants. AllSight asks it through each engine&apos;s API and reads the answers.</DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit(!edit);
          }}
          className="flex flex-col gap-4"
        >
          <FormField
            id="text"
            label="Prompt"
            error={form.error("text")}
            description="Write it the way a customer would ask. Leave your brand name out unless you want a branded prompt."
          >
            <Textarea {...form.bind("text")} rows={2} placeholder="best bakery for custom birthday cakes in Madrid" autoFocus />
          </FormField>
          {duplicate && (
            <p role="status" className="-mt-2 text-xs text-status-serious">
              A similar prompt exists: “{duplicate.text}”. You can still add this one.
            </p>
          )}
          {reworded && <p className="-mt-2 text-xs text-muted-foreground">Changing the wording starts version {edit!.version + 1}. Results before and after stay separate, and charts mark the change.</p>}

          <div className="grid gap-4 sm:grid-cols-2">
            {/* A site with no prompt groups (none can be made yet) doesn't offer the choice. */}
            {groups.length > 0 && (
              <FormField id="groupId" label="Group" optional>
                <SimpleSelect
                  id="groupId"
                  value={v.groupId || "none"}
                  options={[{ value: "none", label: "No group" }, ...groups.map((g) => ({ value: g.id, label: g.name }))]}
                  onChange={(g) => form.set("groupId", g === "none" ? "" : g)}
                  className="w-full"
                />
              </FormField>
            )}
            <FormField id="tags" label="Tags" optional error={form.error("tags")} description="Separated by commas.">
              <Input {...form.bind("tags")} placeholder="cakes, delivery" />
            </FormField>
          </div>

          <fieldset className="flex flex-col gap-2" aria-describedby={form.error("engineIds") ? "engines-error" : undefined}>
            <legend className="mb-1 text-sm font-medium">Engines</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {active.map((e) => (
                <label key={e.id} className="inline-flex min-h-6 items-center gap-2 text-sm">
                  <Checkbox
                    checked={v.engineIds.includes(e.id)}
                    onCheckedChange={(on) => {
                      form.set("engineIds", on ? [...v.engineIds, e.id] : v.engineIds.filter((x) => x !== e.id));
                      form.touch("engineIds");
                    }}
                  />
                  {e.label.split(" · ")[0]}
                  <span className="text-xs text-muted-foreground">{e.label.split(" · ").slice(1).join(" · ")}</span>
                  {e.addOn && <span className="rounded border px-1 text-[11px] text-muted-foreground">paid add-on</span>}
                </label>
              ))}
            </div>
            {active
              .filter((e) => ENGINE_HINTS[e.id] && v.engineIds.includes(e.id))
              .map((e) => (
                <p key={e.id} className="text-xs text-muted-foreground">
                  {e.label.split(" · ")[0]}: {ENGINE_HINTS[e.id]}
                </p>
              ))}
            <ul className="flex flex-col gap-1">
              {unavailable.map((e) => (
                <li key={e.id} className="flex items-start gap-2 text-xs text-muted-foreground">
                  {e.status === "provider_terms" ? <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <Import aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                  <span>{e.note}</span>
                </li>
              ))}
            </ul>
            {form.error("engineIds") && (
              <p id="engines-error" role="alert" className="text-xs text-destructive">
                {form.error("engineIds")}
              </p>
            )}
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="country" label="Market" description="Where the question is asked from: it shapes local results.">
              <div className="flex gap-2">
                <SimpleSelect id="country" value={v.country} options={COUNTRIES} onChange={(c) => form.set("country", c)} label="Country" className="min-w-0 flex-1" />
                <SimpleSelect value={v.language} options={LANGUAGES} onChange={(l) => form.set("language", l)} label="Language" className="min-w-28" />
              </div>
            </FormField>
            <div className="flex flex-col gap-1.5">
              <span id="schedule-label" className="text-sm font-medium">
                Schedule
              </span>
              <ToggleGroup
                aria-label="Kind of prompt"
                value={[v.importance]}
                onValueChange={(next: string[]) => {
                  const kind = next[0] as PromptForm["importance"] | undefined;
                  if (!kind) return;
                  form.set("importance", kind);
                  form.set("samplesPerSlot", RUNS[kind]);
                }}
                variant="outline"
                size="sm"
                spacing={0}
              >
                <ToggleGroupItem value="core">Core · 3 runs</ToggleGroupItem>
                <ToggleGroupItem value="extended">Extended · 1 run</ToggleGroupItem>
              </ToggleGroup>
              <div className="flex flex-wrap items-center gap-2">
                <ToggleGroup
                  aria-labelledby="schedule-label"
                  value={[v.cadence]}
                  onValueChange={(next: string[]) => next[0] && form.set("cadence", next[0] as PromptForm["cadence"])}
                  variant="outline"
                  size="sm"
                  spacing={0}
                >
                  <ToggleGroupItem value="daily">Daily</ToggleGroupItem>
                  <ToggleGroupItem value="weekly">Weekly</ToggleGroupItem>
                </ToggleGroup>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={v.samplesPerSlot}
                  onChange={(e) => form.set("samplesPerSlot", Number(e.target.value))}
                  onBlur={() => form.touch("samplesPerSlot")}
                  aria-label="Runs per slot"
                  aria-invalid={form.error("samplesPerSlot") ? true : undefined}
                  className="h-7 w-16"
                />
                <span className="text-xs text-muted-foreground">runs each time</span>
                {v.cadence === "weekly" && (
                  <SimpleSelect value={String(v.weekday)} options={WEEKDAYS} onChange={(d) => form.set("weekday", Number(d))} label="Day of the week" size="sm" />
                )}
              </div>
              <p className="text-xs text-muted-foreground">Runs are spread across the day (site time), on every engine ticked. Pause it any time from the list.</p>
              {form.error("samplesPerSlot") && <p className="text-xs text-destructive">{form.error("samplesPerSlot")}</p>}
            </div>
          </div>

          <div aria-live="polite" className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-ink-secondary">
            {estimate && estimate.monthly ? (
              <>
                <p>
                  Cost ≈ <span className="font-medium text-foreground">${estimate.usd.toFixed(2)}</span> per {v.cadence === "daily" ? "day" : "week"} · ≈ $
                  {estimate.monthly.usd.toFixed(2)} a month ({estimate.monthly.runs} runs) · ${estimate.budgetLeftUsd.toFixed(2)} of this month&apos;s budget left
                </p>
                {estimate.precisionPts !== undefined && (
                  <p className="mt-0.5 text-muted-foreground">
                    Precision: over 28 days each engine gets {(v.cadence === "daily" ? 28 : 4) * v.samplesPerSlot} runs, so a rate is good to about ±{estimate.precisionPts} points. Answers vary from run to run; more runs give a tighter range.
                  </p>
                )}
              </>
            ) : (
              <p>Working out the cost…</p>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {edit ? (
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={pending} onClick={() => submit(false)}>
                  Create
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? "Creating…" : "Create and run now"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
