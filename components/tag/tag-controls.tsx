"use client";

import { useState, useTransition } from "react";
import { Pause, Play, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { changeSiteTag, createSiteTag } from "@/app/actions/tag";
import type { TagMode } from "@/lib/data/types";

// The tag's mode (02 F6 step 2): cookieless by default, or wait for the
// site's consent banner. Which one is right is the site owner's legal call,
// so the choice says what each does and leaves it to them. Owners and admins
// create the tag, change its mode and switch it off or on.

type Ref = { org: string; host: string };

const MODES: Array<{ value: TagMode; label: string; detail: string }> = [
  {
    value: "cookieless",
    label: "Cookieless (default)",
    detail: "Sends on every page view. Stores nothing on the visitor's device and reads no cookie; visits are pieced together with a hash that changes every day and is never stored.",
  },
  {
    value: "consent",
    label: "Wait for consent",
    detail: "Sends nothing until the site's consent banner allows analytics (Google Consent Mode, IAB TCF, or allsight(\"consent\", true) from your own banner). Same data once allowed.",
  },
];

function ModeChoice({ value, onChange, disabled }: { value: TagMode; onChange: (mode: TagMode) => void; disabled?: boolean }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">Mode</legend>
      <RadioGroup value={value} onValueChange={(v) => onChange(v as TagMode)} aria-label="How the tag asks for consent">
        {MODES.map((m) => (
          <label key={m.value} className="flex items-start gap-2 text-sm">
            <RadioGroupItem value={m.value} className="mt-0.5" disabled={disabled} />
            <span>
              {m.label}
              <span className="block text-xs text-muted-foreground">{m.detail}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

const LEGAL =
  "Which mode a site needs is a legal decision for its owner: in the EU and UK, even a tag that stores nothing reads from the visitor's browser (ePrivacy Art. 5(3), EDPB Guidelines 2/2023), and national exemptions for audience measurement have conditions. When in doubt, wait for consent.";

export function CreateTag({ siteRef, canManage }: { siteRef: Ref; canManage: boolean }) {
  const [mode, setMode] = useState<TagMode>("cookieless");
  const [pending, startTransition] = useTransition();
  if (!canManage) return <p className="text-sm text-ink-secondary">Only the organization&apos;s owners and admins create the tag. Ask one to set it up.</p>;
  return (
    <div className="flex flex-col gap-3">
      <ModeChoice value={mode} onChange={setMode} />
      <p className="text-xs text-muted-foreground">{LEGAL}</p>
      <Button
        className="self-start"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await createSiteTag(siteRef, mode);
            if (!result.ok) toast.error(result.error);
          })
        }
      >
        <Plus />
        {pending ? "Creating…" : "Create the tag"}
      </Button>
    </div>
  );
}

export function TagSettings({ siteRef, mode, enabled, canManage }: { siteRef: Ref; mode: TagMode; enabled: boolean; canManage: boolean }) {
  const [chosen, setChosen] = useState<TagMode>(mode);
  const [pending, startTransition] = useTransition();

  function save(change: { mode?: TagMode; enabled?: boolean }, done: string) {
    startTransition(async () => {
      const result = await changeSiteTag(siteRef, change);
      if (!result.ok) return void toast.error(result.error);
      toast.success(done);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <ModeChoice value={chosen} onChange={setChosen} disabled={!canManage || pending} />
      <p className="text-xs text-muted-foreground">{LEGAL}</p>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          {chosen !== mode && (
            <Button size="sm" disabled={pending} onClick={() => save({ mode: chosen }, "Mode saved. Copy the new snippet onto the site: AllSight applies the mode within a minute.")}>
              Save the mode
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => save({ enabled: !enabled }, enabled ? "Tag switched off: its hits are ignored within a minute." : "Tag switched on.")}
          >
            {enabled ? <Pause /> : <Play />}
            {enabled ? "Switch the tag off" : "Switch the tag on"}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only the organization&apos;s owners and admins change the tag.</p>
      )}
      {chosen !== mode && (
        <p className="text-sm text-ink-secondary">
          {chosen === "consent"
            ? 'The snippet changes too (data-consent="required"). Until the site has the new one, its hits arrive without consent and are dropped.'
            : "The snippet changes too: until the site has the new one, the tag keeps waiting for consent before sending."}
        </p>
      )}
    </div>
  );
}
