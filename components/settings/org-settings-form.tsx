"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { timezoneOptions } from "@/components/onboarding/timezones";
import { saveOrganization } from "@/app/actions/admin";
import type { OrgSettings } from "@/lib/data/types";

// Organization settings · General (uiux 04 B6): the name, the timezone new
// sites start with, and whether the organization manages clients (D2). The
// address (slug) is in every link already shared, so it stays as it is.

export function OrgSettingsForm({ settings }: { settings: OrgSettings }) {
  const [name, setName] = useState(settings.name);
  const [tz, setTz] = useState(settings.defaultTimezone);
  const [agency, setAgency] = useState(settings.managesClients ? "yes" : "no");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const readOnly = !settings.canEdit;
  // An agency with more than one client can't hide them.
  const canHide = settings.clientCount <= 1;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveOrganization(settings.slug, { name, defaultTimezone: tz, managesClients: agency === "yes" });
      if (!result.ok) {
        setErrors(result.fields ?? {});
        if (!result.fields) toast.error(result.error);
        return;
      }
      setErrors({});
      toast.success("Saved.");
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5 rounded-lg border bg-card p-5">
      <FormField id="org-name" label="Organization name" error={errors.name} description="Your agency or your business, as clients and colleagues know it.">
        <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} maxLength={200} className="max-w-md" aria-invalid={errors.name ? true : undefined} />
      </FormField>
      <FormField id="org-address" label="Address" description="It appears in every link already shared, so it can't change here.">
        <code id="org-address" className="font-mono text-sm">
          /{settings.slug}/
        </code>
      </FormField>
      <FormField id="org-timezone" label="Default timezone" description="New websites start with it: days in their charts begin at midnight here. Each site can change its own in its settings.">
        <SimpleSelect id="org-timezone" value={tz} options={timezoneOptions(tz)} onChange={setTz} className="max-w-xs" />
      </FormField>
      <fieldset className="flex flex-col gap-2" disabled={readOnly}>
        <legend className="mb-1 text-sm font-medium">Do you manage websites for clients?</legend>
        <RadioGroup value={agency} onValueChange={(value) => setAgency(value as "yes" | "no")} aria-label="Do you manage websites for clients?">
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="no" className="mt-0.5" disabled={readOnly || (!canHide && settings.managesClients)} />
            <span>
              No, it&apos;s my own business
              <span className="block text-xs text-muted-foreground">
                {!canHide && settings.managesClients
                  ? `You have ${settings.clientCount} clients: archive all but one on Clients first.`
                  : "Your websites sit directly under the organization; there are no clients to manage."}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="yes" className="mt-0.5" disabled={readOnly} />
            <span>
              Yes, I&apos;m an agency or consultant
              <span className="block text-xs text-muted-foreground">Each client&apos;s websites and data stay apart, and you choose who sees which client.</span>
            </span>
          </label>
        </RadioGroup>
      </fieldset>
      {readOnly ? (
        <p className="text-sm text-muted-foreground">Only owners and admins can change these settings.</p>
      ) : (
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
      )}
    </form>
  );
}
