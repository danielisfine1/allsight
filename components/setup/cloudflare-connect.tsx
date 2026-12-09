"use client";

import { useState, useTransition } from "react";
import { Circle, CircleCheck, CircleX, ExternalLink, Eye, EyeOff, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FormField } from "@/components/forms/form-field";
import { checkToken, connectZone } from "@/app/actions/setup";
import type { CloudflareTokenCheck } from "@/lib/data/types";
import { tokenSchema } from "@/lib/validation";

// Connecting Cloudflare with a pasted API token (D19, 02 F4): which
// permissions to give it, verify it, pick the zone, connect. AllSight's
// server checks the token (inspectToken) and keeps it encrypted; only its
// last four characters come back. Logs · Edit is asked for only in the demo:
// AllSight doesn't create Logpush jobs yet, so a real token needs reading.

type Ref = { org: string; host: string };
type Ok = Extract<CloudflareTokenCheck, { ok: true }>;

const PERMISSIONS: { key: keyof Ok["permissions"]; label: string; why: string; required: boolean }[] = [
  { key: "zoneRead", label: "Zone · Zone · Read", why: "to find your site's zone", required: true },
  { key: "analyticsRead", label: "Zone · Analytics · Read", why: "for the 31 days of AI crawler history Cloudflare keeps", required: true },
  { key: "logsEdit", label: "Zone · Logs · Edit", why: "so AllSight can create the log feed (Logpush) that sends every AI crawler request from now on", required: false },
];

export function CloudflareConnect({ siteRef, host, replacing, demo }: { siteRef: Ref; host: string; replacing?: boolean; demo?: boolean }) {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [check, setCheck] = useState<Ok | null>(null);
  const [zone, setZone] = useState<string>("");
  const [pending, startTransition] = useTransition();
  const parsed = tokenSchema.safeParse(token);
  const formatError = touched && !parsed.success ? parsed.error.issues[0].message : null;
  const error = serverError ?? formatError;

  function verify(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!parsed.success) return;
    startTransition(async () => {
      const result = await checkToken(siteRef, token);
      if (!result.ok) return setServerError(result.error);
      if (!result.check.ok) return setServerError(result.check.message);
      setCheck(result.check);
      setZone(result.check.zones.find((z) => z.matches)?.id ?? "");
    });
  }

  function connect() {
    if (!check || !zone) return;
    startTransition(async () => {
      const result = await connectZone(siteRef, token, zone);
      if (!result.ok) return void toast.error(result.error);
      toast.success(replacing ? "Token replaced. The old one is no longer used." : "Cloudflare connected. Importing the last 31 days of history.");
      setToken("");
      setCheck(null);
    });
  }

  const matching = check?.zones.find((z) => z.matches);
  const missingRequired = check ? PERMISSIONS.filter((p) => p.required && check.permissions[p.key] === false) : [];
  const asked = PERMISSIONS.filter((p) => p.required || demo);

  return (
    <div className="flex flex-col gap-5">
      <ol className="flex flex-col gap-2 text-sm">
        <li>
          <span className="font-medium">1. Create an API token in Cloudflare.</span>{" "}
          <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
            My Profile → API Tokens → Create Token → Custom token
            <ExternalLink aria-hidden className="size-3" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </li>
        <li className="flex flex-col gap-1.5">
          <span className="font-medium">2. Give it these permissions, for the zone {host} only:</span>
          <ul className="flex flex-col gap-1 rounded-md border bg-muted/40 p-3 text-xs">
            {asked.map((p) => (
              <li key={p.key} className="flex flex-wrap gap-x-2">
                <code className="font-mono font-medium text-foreground">{p.label}</code>
                <span className="text-muted-foreground">
                  {p.required ? "required" : "recommended"}: {p.why}
                </span>
              </li>
            ))}
            <li className="pt-1 text-muted-foreground">
              Zone Resources: <code className="font-mono text-foreground">Include · Specific zone · {host}</code>. Read-only otherwise: AllSight never changes your settings with this token.
            </li>
          </ul>
        </li>
        <li className="font-medium">3. Paste it below and verify.</li>
      </ol>

      <form onSubmit={verify} noValidate className="flex flex-col gap-2">
        <FormField id="cf-token" label="API token" error={error ?? undefined} description="Stored encrypted on AllSight's server; you'll only see its last four characters again.">
          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-64 flex-1">
              <KeyRound aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="cf-token"
                type={show ? "text" : "password"}
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  setServerError(null);
                  setCheck(null);
                }}
                onBlur={() => token && setTouched(true)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token"
                aria-invalid={error ? true : undefined}
                aria-describedby={`cf-token-description${error ? " cf-token-error" : ""}`}
                className="pr-9 pl-8 font-mono"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? "Hide the token" : "Show the token"}
                aria-pressed={show}
                className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
              >
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <Button type="submit" variant={check ? "outline" : "default"} disabled={pending}>
              {pending && !check ? "Checking…" : "Verify"}
            </Button>
          </div>
        </FormField>
      </form>

      {check && (
        <div aria-live="polite" className="flex flex-col gap-4 rounded-lg border p-4">
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium">
              Cloudflare accepted the token ({check.kind === "account" ? "account" : "user"} token ending {check.last4}). It can:
            </p>
            <ul className="flex flex-col gap-1 text-sm">
              {asked.map((p) => {
                // null: not checked yet (no zone here serves the site); checked again on connect.
                const value = check.permissions[p.key];
                const has = value !== false;
                return (
                  <li key={p.key} className="flex items-start gap-2">
                    {value === null ? (
                      <Circle aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
                    ) : has ? (
                      <CircleCheck aria-hidden className="mt-0.5 size-4 text-status-good" />
                    ) : (
                      <CircleX aria-hidden className={p.required ? "mt-0.5 size-4 text-status-critical" : "mt-0.5 size-4 text-status-warning"} />
                    )}
                    <span>
                      <span className="sr-only">{value === null ? "Not checked yet" : has ? "Has" : "Missing"}: </span>
                      <code className="font-mono text-xs">{p.label}</code>
                      {value === null && <span className="block text-xs text-muted-foreground">Checked for the zone you pick when you connect.</span>}
                      {!has && (
                        <span className="block text-xs text-muted-foreground">
                          {p.required ? `Required ${p.why}. Add it to the token in Cloudflare and verify again.` : `Without it you get the 31 days of history but no full logs from today. You can add it later.`}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {missingRequired.length === 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Which zone is {host}?</legend>
              {!matching && (
                <p role="alert" className="text-xs text-status-serious">
                  This token can&apos;t see a zone named {host}. Edit the token&apos;s Zone Resources in Cloudflare to include it, or pick the zone that serves the site.
                </p>
              )}
              <RadioGroup value={zone} onValueChange={(v) => setZone(String(v))} aria-label="Cloudflare zones this token can see">
                {check.zones.map((z) => (
                  <label key={z.id} className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value={z.id} />
                    <span className="font-medium">{z.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {z.plan} plan{z.matches ? " · matches this site" : ""}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </fieldset>
          )}

          {missingRequired.length === 0 && (
            <div>
              <Button onClick={connect} disabled={!zone || pending}>
                {pending ? "Connecting…" : `${replacing ? "Use this token for" : "Connect"} ${check.zones.find((z) => z.id === zone)?.name ?? "the zone"}`}
              </Button>
            </div>
          )}
        </div>
      )}
      {demo && <p className="text-xs text-muted-foreground">Trying the demo: a token containing “bad” is rejected, “noanalytics” lacks Analytics Read, “nologs” lacks Logs Edit, “nozone” can&apos;t see this site.</p>}
    </div>
  );
}
