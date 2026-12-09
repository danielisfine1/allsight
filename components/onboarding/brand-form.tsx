"use client";

import { useEffect, useState, useTransition } from "react";
import { Ban, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { COUNTRIES, LANGUAGES } from "@/components/answers/prompt-dialog";
import { finishBrand } from "@/app/actions/setup";
import type { CostEstimate, Engine } from "@/lib/data/types";
import { estimatePrompt as estimateOne } from "@/app/actions/prompts";
import { useZodForm } from "@/lib/use-zod-form";
import { brandSchema } from "@/lib/validation";

// The last step (02 F2 steps 3, 4 and 6): the names answers are matched
// against, the competitors to watch, and the first 3–5 prompts. They run
// straight away on the engines AllSight can run for the site, so the
// Overview has answers within a minute; the cost is shown before anything
// runs. A demo site (engines null) shows the demo's three engines.

const DEMO_ENGINES: Pick<Engine, "id" | "label">[] = [
  { id: "openai.luna.search", label: "ChatGPT" },
  { id: "anthropic.haiku.search", label: "Claude" },
  { id: "perplexity.sonar.search", label: "Perplexity" },
];

export function BrandForm({ siteRef, suggestion, country, engines }: { siteRef: { org: string; host: string }; suggestion: string; country: string; engines: Engine[] | null }) {
  const runs = engines ?? DEMO_ENGINES;
  const ids = runs.map((e) => e.id);
  const form = useZodForm(brandSchema, { brands: suggestion ? [suggestion] : [], competitors: [] as { name: string; domain: string }[], prompts: ["", "", "", "", ""] });
  const v = form.values;
  const [brand, setBrand] = useState("");
  const [market, setMarket] = useState({ country, language: "en" });
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [pending, startTransition] = useTransition();
  const filled = v.prompts.filter((p) => p.trim()).length;

  useEffect(() => {
    if (ids.length) estimateOne(siteRef, ids, "daily", 3).then(setEstimate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);

  function addBrand() {
    const name = brand.trim();
    if (!name) return;
    form.set("brands", [...new Set([...v.brands, name])]);
    setBrand("");
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.submit()) return;
    startTransition(async () => {
      const result = await finishBrand(siteRef, v, market);
      if (result && !result.ok && result.fields) for (const [key, message] of Object.entries(result.fields)) form.setServerError(key, message);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Brand names</legend>
        <p className="text-xs text-muted-foreground">Answers count as mentioning you when they use one of these. Add the names customers actually say, and common spellings.</p>
        {v.brands.length > 0 && (
          <ul aria-label="Brand names" className="flex flex-wrap gap-1.5">
            {v.brands.map((b, i) => (
              <li key={b} className="inline-flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-sm">
                {b}
                {form.error(`brands.${i}`) && <span className="text-xs text-destructive">{form.error(`brands.${i}`)}</span>}
                <button type="button" aria-label={`Remove ${b}`} onClick={() => form.set("brands", v.brands.filter((x) => x !== b))} className="flex size-6 items-center justify-center rounded-sm hover:bg-muted">
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-1.5">
          <Input
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addBrand();
              }
            }}
            onBlur={() => form.touch("brands")}
            placeholder="Bakery Co"
            aria-label="Add a brand name"
            aria-invalid={form.error("brands") ? true : undefined}
            aria-describedby={form.error("brands") ? "brands-error" : undefined}
          />
          <Button type="button" variant="outline" onClick={addBrand}>
            Add
          </Button>
        </div>
        {form.error("brands") && (
          <p id="brands-error" role="alert" className="text-xs text-destructive">
            {form.error("brands")}
          </p>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">
          Competitors <span className="font-normal text-muted-foreground">(optional, up to 5)</span>
        </legend>
        <p className="text-xs text-muted-foreground">The businesses AI answers recommend instead of you. They&apos;re highlighted in every answer.</p>
        {v.competitors.map((c, i) => (
          <div key={i} className="flex flex-wrap items-start gap-1.5">
            <div className="flex min-w-40 flex-1 flex-col gap-1">
              <Input
                value={c.name}
                onChange={(e) => form.set("competitors", v.competitors.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                onBlur={() => form.touch(`competitors.${i}.name`)}
                placeholder="Name"
                aria-label={`Competitor ${i + 1} name`}
                aria-invalid={form.error(`competitors.${i}.name`) ? true : undefined}
              />
              {form.error(`competitors.${i}.name`) && <p className="text-xs text-destructive">{form.error(`competitors.${i}.name`)}</p>}
            </div>
            <div className="flex min-w-40 flex-1 flex-col gap-1">
              <Input
                value={c.domain}
                onChange={(e) => form.set("competitors", v.competitors.map((x, j) => (j === i ? { ...x, domain: e.target.value } : x)))}
                onBlur={() => form.touch(`competitors.${i}.domain`)}
                placeholder="their-domain.com"
                aria-label={`Competitor ${i + 1} domain`}
                aria-invalid={form.error(`competitors.${i}.domain`) ? true : undefined}
                spellCheck={false}
              />
              {form.error(`competitors.${i}.domain`) && <p className="text-xs text-destructive">{form.error(`competitors.${i}.domain`)}</p>}
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove competitor ${i + 1}`} onClick={() => form.set("competitors", v.competitors.filter((_, j) => j !== i))}>
              <X />
            </Button>
          </div>
        ))}
        {v.competitors.length < 5 && (
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => form.set("competitors", [...v.competitors, { name: "", domain: "" }])}>
            <Plus />
            Add a competitor
          </Button>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">First prompts (3 to 5)</legend>
        <p className="text-xs text-muted-foreground">Questions your customers ask AI assistants, written the way they&apos;d ask. Leave your brand out unless you want a branded prompt.</p>
        {v.prompts.map((p, i) => (
          <FormField key={i} id={`prompt-${i}`} label={<span className="sr-only">Prompt {i + 1}</span>} error={form.error(`prompts.${i}`)}>
            <Input
              id={`prompt-${i}`}
              value={p}
              onChange={(e) => form.set("prompts", v.prompts.map((x, j) => (j === i ? e.target.value : x)))}
              onBlur={() => form.touch(`prompts.${i}`)}
              placeholder={i < 3 ? `Prompt ${i + 1}, e.g. ${["best bakery for birthday cakes in Madrid", "where to buy sourdough bread near me", "gluten-free bakery that delivers"][i]}` : `Prompt ${i + 1} (optional)`}
              aria-invalid={form.error(`prompts.${i}`) ? true : undefined}
            />
          </FormField>
        ))}
        {form.error("prompts") && (
          <p role="alert" className="text-xs text-destructive">
            {form.error("prompts")}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-sm text-muted-foreground">Asked from</span>
          <SimpleSelect value={market.country} options={COUNTRIES} onChange={(c) => setMarket((m) => ({ ...m, country: c }))} label="Country" size="sm" />
          <SimpleSelect value={market.language} options={LANGUAGES} onChange={(l) => setMarket((m) => ({ ...m, language: l }))} label="Language" size="sm" />
        </div>
      </fieldset>

      <div aria-live="polite" className="flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs text-ink-secondary">
        <p>
          {runs.length
            ? `Runs on ${runs.map((e) => e.label).join(", ")}, 3 times a day each, through ${runs.length === 1 ? "its API" : "their APIs"}.`
            : "No engine can run for this site yet: the prompts are saved and run once one can."}
          {estimate?.monthly && filled > 0 && (
            <>
              {" "}
              {filled} prompt{filled === 1 ? "" : "s"} ≈ <span className="font-medium text-foreground">${(estimate.monthly.usd * filled).toFixed(2)} a month</span>; ${estimate.budgetLeftUsd.toFixed(2)} of this month&apos;s budget is
              left.
            </>
          )}
        </p>
        <p className="flex items-start gap-1.5 text-muted-foreground">
          <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          Copilot isn&apos;t asked: it has no API.
        </p>
      </div>

      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Starting the first runs…" : "Finish and open the Overview"}
      </Button>
    </form>
  );
}
