"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { carriedQuery } from "@/lib/url-state";
import type { Site } from "@/lib/data/types";
import { cn } from "@/lib/utils";
import { LogoMark } from "./logo";
import { useShell } from "./shell-context";
import { HealthIcon, healthLabel } from "./site-health";

// Organization / Client / Site (03 §2). Each segment opens a searchable menu
// of the level under the one above it: the site menu lists the current
// client's sites only, and other clients are reached through the client menu.
// Switching site keeps the page type, range and compare, and the filters that
// mean something on any site; a direct business never sees the client layer.

export function ContextSwitcher() {
  const { scope, org, client, site, siteBase } = useShell();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();

  // The page type to keep: the first segment under the site ("crawlers"), not an entity id.
  const section = siteBase && pathname.startsWith(siteBase) ? pathname.slice(siteBase.length).split("/").slice(0, 2).join("/") : "";

  function siteHref(target: Site) {
    return `/${org.slug}/${target.primaryHost}${section}${carriedQuery(new URLSearchParams(search), { otherSite: target.id !== site?.id })}`;
  }

  // The client layer shows once the org has a named client. The org's own
  // websites (its implicit client, kept when a direct business starts managing
  // clients) then sit beside its clients, under the org's name.
  const clientLayer = org.clients.some((c) => !c.implicit);
  const clients = org.clients.filter((c) => !c.implicit || c.sites.length || c.id === client?.id);
  const clientName = (c: { implicit: boolean; name: string }) => (c.implicit ? org.name : c.name);

  return (
    <div className="flex flex-col gap-0.5">
      <Segment
        label="Organization"
        current={
          <>
            <LogoMark />
            <span className="truncate font-semibold">{org.name}</span>
          </>
        }
        placeholder="Find an organization…"
        items={scope.organizations.map((o) => ({ value: o.slug, label: o.name, onSelect: () => router.push(`/${o.slug}`) }))}
        selected={org.slug}
        className="pl-1.5"
      />
      {client && clientLayer && (
        <Segment
          label="Client"
          current={<span className="truncate">{clientName(client)}</span>}
          placeholder="Find a client…"
          items={clients.map((c) => ({
            value: c.id,
            label: clientName(c),
            hint: `${c.sites.length} site${c.sites.length === 1 ? "" : "s"}`,
            onSelect: () => c.sites[0] && router.push(siteHref(c.sites[0])),
          }))}
          selected={client.id}
          className="pl-8"
        />
      )}
      {client && site && (
        <Segment
          label="Site"
          current={
            <>
              <HealthIcon health={site.health} />
              <span className="truncate">{site.primaryHost}</span>
            </>
          }
          placeholder={clientLayer ? `Find a site of ${clientName(client)}…` : "Find a site…"}
          items={client.sites.map((s) => ({
            value: s.id,
            label: s.primaryHost,
            icon: <HealthIcon health={s.health} />,
            hint: `${healthLabel(s.health)} · ${s.healthNote}`,
            onSelect: () => router.push(siteHref(s)),
          }))}
          selected={site.id}
          className="pl-8"
        />
      )}
    </div>
  );
}

type Item = { value: string; label: string; hint?: string; icon?: React.ReactNode; onSelect: () => void };

function Segment({
  label,
  current,
  placeholder,
  items,
  selected,
  className,
}: {
  label: string;
  current: React.ReactNode;
  placeholder: string;
  items: Item[];
  selected: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${label}: switch`}
        className={cn(
          "flex h-8 w-full min-w-0 items-center gap-2 rounded-md pr-1.5 text-left text-sm hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent",
          className,
        )}
      >
        {current}
        <ChevronsUpDown aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={placeholder} />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            <CommandGroup>
              {items.map((item) => (
                <CommandItem
                  key={item.value}
                  value={`${item.label} ${item.hint ?? ""}`}
                  data-checked={item.value === selected}
                  onSelect={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                >
                  {item.icon}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{item.label}</span>
                    {item.hint && <span className="truncate text-xs text-muted-foreground">{item.hint}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
