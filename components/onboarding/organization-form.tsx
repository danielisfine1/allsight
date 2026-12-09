"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { slugAvailable, startOrganization } from "@/app/actions/setup";
import { useZodForm } from "@/lib/use-zod-form";
import { organizationSchema, slugify } from "@/lib/validation";
import { timezoneOptions } from "./timezones";

// Create an organization (02 F1 step 3): name, its address (checked live),
// the timezone days start in, and one question that decides whether the
// client layer exists (a direct business gets one hidden client, D2).

const noop = () => () => {};

export function OrganizationForm() {
  // The browser's timezone is only known after hydration: offered, not assumed.
  const browserTz = useSyncExternalStore(noop, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => null);
  const form = useZodForm(organizationSchema, { name: "", slug: "", timezone: "Europe/Madrid", agency: "no" as const });
  const v = form.values;
  const [slugEdited, setSlugEdited] = useState(false);
  const [available, setAvailable] = useState<{ slug: string; ok: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const slugValid = organizationSchema.shape.slug.safeParse(v.slug).success;

  // Live availability check, after a pause in typing.
  useEffect(() => {
    if (!slugValid) return;
    const slug = v.slug;
    const timer = setTimeout(() => {
      slugAvailable(slug).then((ok) => {
        setAvailable({ slug, ok });
        if (!ok) form.setServerError("slug", `${slug} is taken. Try ${slug}-2, or add your city.`);
      });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- check when the slug changes
  }, [v.slug, slugValid]);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.submit()) return;
    startTransition(async () => {
      const result = await startOrganization(v);
      if (result && !result.ok) {
        if (result.fields) for (const [key, message] of Object.entries(result.fields)) form.setServerError(key, message);
      }
    });
  }

  const free = available && available.slug === v.slug && available.ok && slugValid;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormField id="name" label="Organization name" error={form.error("name")} description="Your agency or your business, as clients and colleagues know it.">
        <Input
          {...form.bind("name")}
          onChange={(e) => {
            form.set("name", e.target.value);
            if (!slugEdited) form.set("slug", slugify(e.target.value));
          }}
          autoComplete="organization"
          autoFocus
        />
      </FormField>
      <FormField
        id="slug"
        label="Address"
        error={form.error("slug")}
        description={
          free ? (
            <span className="inline-flex items-center gap-1 text-status-good">
              <CircleCheck aria-hidden className="size-3.5" />
              Available: your links will start /{v.slug}/
            </span>
          ) : (
            "Lowercase letters, numbers and hyphens. It appears in every link you share."
          )
        }
      >
        <div className="flex items-center rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
          <span className="pl-2.5 text-sm text-muted-foreground">/</span>
          <Input
            {...form.bind("slug")}
            onChange={(e) => {
              setSlugEdited(true);
              form.set("slug", e.target.value.toLowerCase());
            }}
            className="border-0 pl-0.5 focus-visible:ring-0"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      </FormField>
      <FormField id="timezone" label="Timezone" error={form.error("timezone")} description="Days in every chart start at midnight here. Each site can use its own.">
        <div className="flex flex-wrap items-center gap-2">
          <SimpleSelect id="timezone" value={v.timezone} options={timezoneOptions(browserTz ?? undefined)} onChange={(tz) => form.set("timezone", tz)} className="min-w-56 flex-1" />
          {browserTz && browserTz !== v.timezone && (
            <Button type="button" variant="ghost" size="sm" onClick={() => form.set("timezone", browserTz)}>
              Use mine ({browserTz.replace(/_/g, " ")})
            </Button>
          )}
        </div>
      </FormField>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Do you manage websites for clients?</legend>
        <RadioGroup value={v.agency} onValueChange={(value) => form.set("agency", value as "no" | "yes")}>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="no" className="mt-0.5" />
            <span>
              No, it&apos;s my own business
              <span className="block text-xs text-muted-foreground">You add your website straight away; there are no clients to manage.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="yes" className="mt-0.5" />
            <span>
              Yes, I&apos;m an agency
              <span className="block text-xs text-muted-foreground">Each client gets its own space: its sites, its data, and later its own logins and reports.</span>
            </span>
          </label>
        </RadioGroup>
      </fieldset>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Creating…" : "Create organization and add a website"}
      </Button>
    </form>
  );
}
