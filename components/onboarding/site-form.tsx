"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { addSite, hostAvailable } from "@/app/actions/setup";
import { useZodForm } from "@/lib/use-zod-form";
import { isHost, normalizeHost, siteSchema } from "@/lib/validation";
import { timezoneOptions } from "./timezones";

// Step 1, the website (02 F2): its domain (normalised as typed, checked
// live), extra hostnames, and the timezone its days start in. An agency also
// names the client the site belongs to.

export function SiteForm({ org, agency, timezone }: { org: string; agency: boolean; timezone: string }) {
  const router = useRouter();
  const form = useZodForm(siteSchema(agency), { clientName: "", domain: "", extraHosts: [] as string[], timezone });
  const v = form.values;
  const [host, setHost] = useState("");
  const [hostError, setHostError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const normalised = normalizeHost(v.domain);

  function addHost() {
    const h = normalizeHost(host);
    if (!h) return;
    if (!isHost(h)) return setHostError("That isn't a hostname. Use something like blog.bakery.com.");
    if (h === normalised) return setHostError("That's the main domain already.");
    form.set("extraHosts", [...new Set([...v.extraHosts, h])]);
    setHost("");
    setHostError(null);
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.submit()) return;
    startTransition(async () => {
      const result = await addSite(org, agency, v);
      if (!result.ok) {
        if (result.fields) for (const [key, message] of Object.entries(result.fields)) form.setServerError(key, message);
        else form.setServerError("domain", result.error);
        return;
      }
      router.push(`/${org}/new-site?site=${result.host}&step=cloudflare`);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      {agency && (
        <FormField id="clientName" label="Client" error={form.error("clientName")} description="The business this website belongs to. Its data stays separate from your other clients'.">
          <Input {...form.bind("clientName")} placeholder="Bakery Co" autoFocus />
        </FormField>
      )}
      <FormField
        id="domain"
        label="Domain"
        error={form.error("domain")}
        description={normalised && normalised !== v.domain.trim() && isHost(normalised) ? `Saved as ${normalised}: www and the bare domain count as one site.` : "Like bakery.com. www and the bare domain count as one site."}
      >
        <Input
          {...form.bind("domain")}
          onBlur={() => {
            form.touch("domain");
            if (isHost(normalised)) hostAvailable(normalised).then((ok) => !ok && form.setServerError("domain", `${normalised} is already monitored in AllSight. Ask its owner to invite you, or check the spelling.`));
          }}
          placeholder="bakery.com"
          autoComplete="url"
          spellCheck={false}
          autoFocus={!agency}
        />
      </FormField>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          Other hostnames <span className="font-normal text-muted-foreground">(optional)</span>
        </span>
        {v.extraHosts.length > 0 && (
          <ul aria-label="Other hostnames" className="flex flex-wrap gap-1.5">
            {v.extraHosts.map((h) => (
              <li key={h} className="inline-flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs">
                {h}
                <button type="button" aria-label={`Remove ${h}`} onClick={() => form.set("extraHosts", v.extraHosts.filter((x) => x !== h))} className="flex size-6 items-center justify-center rounded-sm hover:bg-muted">
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-1.5">
          <Input
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              setHostError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addHost();
              }
            }}
            placeholder="blog.bakery.com"
            aria-label="Add a hostname"
            aria-invalid={hostError ? true : undefined}
            aria-describedby="hosts-help"
          />
          <Button type="button" variant="outline" onClick={addHost}>
            Add
          </Button>
        </div>
        <p id="hosts-help" role={hostError ? "alert" : undefined} className={hostError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {hostError ?? "Subdomains that are part of the same site. Each one stays its own set of pages."}
        </p>
      </div>
      <FormField id="timezone" label="Timezone" description="Days in every chart start at midnight here.">
        <SimpleSelect id="timezone" value={v.timezone} options={timezoneOptions(timezone)} onChange={(tz) => form.set("timezone", tz)} className="w-full" />
      </FormField>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Adding…" : "Add the website"}
      </Button>
    </form>
  );
}
