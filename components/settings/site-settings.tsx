"use client";

import { useState, useTransition } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section } from "@/components/overview/shared";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { COUNTRIES, LANGUAGES } from "@/components/answers/prompt-dialog";
import { timezoneOptions } from "@/components/onboarding/timezones";
import { addSiteHost, archivePageGroupAction, archiveSiteHost, makePrimary, saveBrandAction, savePageGroupAction, saveSite, saveSiteMarkets } from "@/app/actions/admin";
import type { SiteRef } from "@/app/actions/access";
import type { AliasInput, PageGroup, SiteMarket, SiteSettings, TrackedEntityInput } from "@/lib/data/types";
import { formatCount, formatDate } from "@/lib/format";

// Site settings (uiux 04 D5): General (name, timezone), hosts and the
// primary host, the brand names and competitors answers are scored against,
// markets, and page groups. Owners and admins change the first two;
// specialists the rest; everyone else reads.

export function SiteSettingsPanel({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  return (
    <div className="flex flex-col gap-4">
      <General siteRef={siteRef} settings={settings} />
      <Hosts siteRef={siteRef} settings={settings} />
      <Brand siteRef={siteRef} settings={settings} />
      <Markets siteRef={siteRef} settings={settings} />
      <PageGroups siteRef={siteRef} settings={settings} />
    </div>
  );
}

function General({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  const [name, setName] = useState(settings.name);
  const [tz, setTz] = useState(settings.timezone);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const moved = tz !== settings.timezone;
  return (
    <Section title="General" description="The site's name in AllSight, and the timezone its days start in.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            const result = await saveSite(siteRef, { name, timezone: tz });
            if (!result.ok) {
              setErrors(result.fields ?? {});
              if (!result.fields) toast.error(result.error);
              return;
            }
            setErrors({});
            toast.success(moved ? "Saved. Daily numbers are being recomputed in the new timezone." : "Saved.");
          });
        }}
        noValidate
        className="flex flex-col gap-4"
      >
        <FormField id="site-name" label="Name" error={errors.name}>
          <Input id="site-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!settings.canManage} maxLength={200} className="max-w-md" />
        </FormField>
        <FormField
          id="site-timezone"
          label="Timezone"
          description={moved ? "Every daily number moves to the new day boundaries: AllSight recomputes the site's history, which takes a few minutes." : "Days in every chart start at midnight here."}
        >
          <SimpleSelect id="site-timezone" value={tz} options={timezoneOptions(settings.timezone)} onChange={setTz} className="max-w-xs" />
        </FormField>
        {settings.canManage ? (
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Owners and admins change these.</p>
        )}
      </form>
    </Section>
  );
}

function Hosts({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  const [host, setHost] = useState("");
  const [merge, setMerge] = useState(false);
  const [promoting, setPromoting] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const primary = settings.hosts.find((h) => h.isPrimary)!;

  function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>, success: string) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) return void toast.error(result.error);
      toast.success(success);
    });
  }

  return (
    <Section
      title="Hosts"
      description="The addresses the site answers at. Hosts that share the primary host's pages (www and the bare domain) are counted as one; other hosts (a blog subdomain) keep their own pages."
    >
      <ul className="flex flex-col divide-y rounded-md border">
        {settings.hosts.map((h) => (
          <li key={h.host} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{h.host}</span>
              {h.isPrimary ? <Badge variant="secondary">Primary</Badge> : <span className="text-xs text-muted-foreground">{h.mergeIntoPrimary ? `same pages as ${primary.host}` : "its own pages"}</span>}
            </span>
            {settings.canManage && !h.isPrimary && (
              <span className="flex gap-1">
                <Button variant="ghost" size="sm" onClick={() => setPromoting(h.host)} disabled={pending}>
                  Make primary
                </Button>
                <Button variant="ghost" size="sm" onClick={() => run(() => archiveSiteHost(siteRef, h.host), `${h.host} removed. Its pages stay.`)} disabled={pending}>
                  Remove
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {settings.canManage && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const value = host;
            startTransition(async () => {
              const result = await addSiteHost(siteRef, value, merge);
              if (!result.ok) return void toast.error(result.error);
              toast.success(`${value.trim()} added.`);
              setHost("");
              setMerge(false);
            });
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <FormField id="new-host" label="Add a host" className="min-w-56 flex-1">
            <Input id="new-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder={`blog.${primary.host.replace(/^www\./, "")}`} autoComplete="off" spellCheck={false} />
          </FormField>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <Checkbox checked={merge} onCheckedChange={(on) => setMerge(on === true)} />
            Same pages as {primary.host}
          </label>
          <Button type="submit" variant="outline" disabled={pending || !host.trim()}>
            <Plus />
            Add
          </Button>
        </form>
      )}
      <AlertDialog open={!!promoting} onOpenChange={(open) => !open && setPromoting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make {promoting} the primary host?</AlertDialogTitle>
            <AlertDialogDescription>
              The site&apos;s pages filed under {primary.host} move to {promoting} (their history comes with them), {primary.host} then counts as the same pages, and the site&apos;s address in AllSight becomes /{siteRef.org}/{promoting}. If both hosts already have the same page, nothing changes and AllSight says so.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={() => {
                const target = promoting!;
                startTransition(async () => {
                  const result = await makePrimary(siteRef, target);
                  setPromoting(null);
                  if (result && !result.ok) toast.error(result.error);
                });
              }}
            >
              Make primary
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}

// Brand and competitors: names, aliases and domains, edited as comma-separated lists.
type Row = { name: string; aliases: string; domains: string; flags: AliasInput[] };

const toRow = (e: TrackedEntityInput): Row => ({ name: e.name, aliases: e.aliases.map((a) => a.text).join(", "), domains: e.domains.join(", "), flags: e.aliases });
const split = (value: string) => [...new Set(value.split(",").map((v) => v.trim()).filter(Boolean))];
const toEntity = (r: Row): TrackedEntityInput => ({
  name: r.name,
  // An alias kept as it was keeps its matching options (exact case, ambiguous, plural).
  aliases: split(r.aliases).map((text) => r.flags.find((f) => f.text === text) ?? { text }),
  domains: split(r.domains),
});

function EntityRows({ label, rows, onChange, readOnly, namePlaceholder }: { label: string; rows: Row[]; onChange: (rows: Row[]) => void; readOnly: boolean; namePlaceholder: string }) {
  const set = (i: number, patch: Partial<Row>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset className="flex flex-col gap-2" disabled={readOnly}>
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      {rows.length > 0 && (
        <div className="hidden grid-cols-[1fr_1.4fr_1fr_2rem] gap-2 text-xs text-muted-foreground sm:grid">
          <span>Name</span>
          <span>Also written as (comma-separated)</span>
          <span>Domains</span>
          <span />
        </div>
      )}
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1.4fr_1fr_2rem]">
          <Input value={r.name} onChange={(e) => set(i, { name: e.target.value })} placeholder={namePlaceholder} aria-label={`${label} ${i + 1}: name`} maxLength={100} />
          <Input value={r.aliases} onChange={(e) => set(i, { aliases: e.target.value })} placeholder="Acme Inc, ACME" aria-label={`${label} ${i + 1}: also written as`} />
          <Input value={r.domains} onChange={(e) => set(i, { domains: e.target.value })} placeholder="acme.com" aria-label={`${label} ${i + 1}: domains`} spellCheck={false} />
          {!readOnly && (
            <Button type="button" variant="ghost" size="icon" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || `${label} ${i + 1}`}`}>
              <X />
            </Button>
          )}
        </div>
      ))}
      {!readOnly && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, { name: "", aliases: "", domains: "", flags: [] }])}>
            <Plus />
            Add
          </Button>
        </div>
      )}
    </fieldset>
  );
}

function Brand({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  const [brands, setBrands] = useState(settings.brand.brands.map(toRow));
  const [competitors, setCompetitors] = useState(settings.brand.competitors.map(toRow));
  const [pending, startTransition] = useTransition();
  const readOnly = !settings.canEdit;
  const saved = settings.brand.isDefault
    ? "Nobody has set these up yet: AllSight uses the site's name and domain."
    : `Version ${settings.brand.version}${settings.brand.savedAt ? `, saved ${formatDate(settings.brand.savedAt.slice(0, 10), { year: true })}` : ""}.`;
  return (
    <Section
      title="Brand and competitors"
      description={`What AI answers are checked for: a mention is one of these names, a citation one of these domains. Saving starts a new version; past runs keep the version they were scored with. ${saved}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            const result = await saveBrandAction(siteRef, { brands: brands.map(toEntity), competitors: competitors.map(toEntity) });
            if (!result.ok) return void toast.error(result.error);
            toast.success("Saved. New answers are scored against this version.");
          });
        }}
        className="flex flex-col gap-5"
      >
        <EntityRows label="Your brand" rows={brands} onChange={setBrands} readOnly={readOnly} namePlaceholder="Your company or product" />
        <EntityRows label="Competitors" rows={competitors} onChange={setCompetitors} readOnly={readOnly} namePlaceholder="A competitor" />
        {readOnly ? (
          <p className="text-xs text-muted-foreground">Owners, admins and specialists change these.</p>
        ) : (
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save brand and competitors"}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

function withValue(options: { value: string; label: string }[], value: string) {
  return options.some((o) => o.value === value) ? options : [{ value, label: value }, ...options];
}

function Markets({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  const [markets, setMarkets] = useState<SiteMarket[]>(settings.markets);
  const [pending, startTransition] = useTransition();
  const readOnly = !settings.canEdit;
  const set = (i: number, patch: Partial<SiteMarket>) => setMarkets((all) => all.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <Section title="Markets" description="The countries and languages the site serves. The first is the default market for new prompts.">
      {markets.length === 0 && <p className="text-sm text-muted-foreground">None set: prompts use the market chosen when each is added.</p>}
      <ul className="flex flex-col gap-2">
        {markets.map((m, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <SimpleSelect value={m.country} options={withValue(COUNTRIES, m.country)} onChange={(country) => set(i, { country })} label={`Market ${i + 1}: country`} size="sm" className="w-48" />
            <SimpleSelect value={m.language} options={withValue(LANGUAGES, m.language)} onChange={(language) => set(i, { language })} label={`Market ${i + 1}: language`} size="sm" className="w-36" />
            {i === 0 && <Badge variant="secondary">Default</Badge>}
            {!readOnly && (
              <Button variant="ghost" size="icon" onClick={() => setMarkets((all) => all.filter((_, j) => j !== i))} aria-label={`Remove market ${i + 1}`}>
                <X />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!readOnly && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setMarkets((all) => [...all, { country: "US", language: "en" }])} disabled={markets.length >= 20}>
            <Plus />
            Add a market
          </Button>
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await saveSiteMarkets(siteRef, markets);
                if (!result.ok) return void toast.error(result.error);
                toast.success("Markets saved.");
              })
            }
          >
            {pending ? "Saving…" : "Save markets"}
          </Button>
        </div>
      )}
    </Section>
  );
}

function PageGroups({ siteRef, settings }: { siteRef: SiteRef; settings: SiteSettings }) {
  const [editing, setEditing] = useState<PageGroup | "new" | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <Section title="Page groups" description="Named sets of pages by path, such as Blog for /blog. Filters and decisions will use them.">
      {settings.pageGroups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No page groups yet.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {settings.pageGroups.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{g.name}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{g.prefixes.join("  ")}</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="text-xs text-muted-foreground">{formatCount(g.pageCount)} {g.pageCount === 1 ? "page" : "pages"} today</span>
                {settings.canEdit && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setEditing(g)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        startTransition(async () => {
                          const result = await archivePageGroupAction(siteRef, g.id);
                          if (!result.ok) return void toast.error(result.error);
                          toast.success(`${g.name} removed.`);
                        })
                      }
                    >
                      Remove
                    </Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {settings.canEdit && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus />
            New page group
          </Button>
        </div>
      )}
      {editing && <PageGroupDialog siteRef={siteRef} group={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

function PageGroupDialog({ siteRef, group, onClose }: { siteRef: SiteRef; group: PageGroup | null; onClose: () => void }) {
  const [name, setName] = useState(group?.name ?? "");
  const [prefixes, setPrefixes] = useState(group?.prefixes.join("\n") ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{group ? `Edit ${group.name}` : "New page group"}</DialogTitle>
          <DialogDescription>A page belongs when its path is one of these or sits under one: /blog takes /blog and /blog/any-post.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              const result = await savePageGroupAction(siteRef, { ...(group ? { id: group.id } : {}), name, prefixes: prefixes.split("\n") });
              if (!result.ok) {
                setErrors(result.fields ?? {});
                if (!result.fields) toast.error(result.error);
                return;
              }
              toast.success(`${name.trim()} saved.`);
              onClose();
            });
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          <FormField id="group-name" label="Name" error={errors.name}>
            <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Blog" maxLength={100} autoFocus aria-invalid={errors.name ? true : undefined} />
          </FormField>
          <FormField id="group-prefixes" label="Paths, one per line" error={errors.prefixes}>
            <Textarea id="group-prefixes" value={prefixes} onChange={(e) => setPrefixes(e.target.value)} placeholder={"/blog\n/news"} rows={4} className="font-mono" aria-invalid={errors.prefixes ? true : undefined} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
