"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";
import { useTheme } from "next-themes";
import { Flag, Link2, Moon, Sun } from "lucide-react";
import { useLogDecision } from "@/components/decisions/log-decision";
import { toast } from "sonner";
import {
  CommandDialog,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { carriedQuery } from "@/lib/url-state";
import { ORG_NAV, SITE_FOOTER_NAV, SITE_NAV } from "./nav";
import { useShell } from "./shell-context";
import { HealthIcon } from "./site-health";

// ⌘K: jump to a page, switch site, or run an action (03 §3.5); plus the
// two-key "g o", "g c" … shortcuts (03 §3.6), which stay off while typing.

export function CommandMenu() {
  const { org, site, siteBase, orgBase, commandOpen, setCommandOpen } = useShell();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const { resolvedTheme, setTheme } = useTheme();
  const carried = carriedQuery(new URLSearchParams(search));
  const logDecision = useLogDecision();
  const base = siteBase ?? orgBase;
  const pages = useMemo(() => (site ? [...SITE_NAV.flatMap((g) => g.items), ...SITE_FOOTER_NAV] : ORG_NAV.flatMap((g) => g.items)), [site]);

  const go = (href: string) => {
    setCommandOpen(false);
    router.push(href);
  };

  // ⌘K / Ctrl+K anywhere; g + letter outside text fields.
  const pendingG = useRef<number | null>(null);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setCommandOpen(!commandOpen);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      if (pendingG.current !== null && Date.now() - pendingG.current < 1200) {
        pendingG.current = null;
        const item = pages.find((p) => p.shortcut === `g ${event.key}`);
        if (item) {
          event.preventDefault();
          router.push(`${item.path ? `${base}/${item.path}` : base}${site ? carried : ""}`);
        }
        return;
      }
      if (event.key === "g") pendingG.current = Date.now();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [base, carried, commandOpen, pages, router, setCommandOpen, site]);

  return (
    <CommandDialog open={commandOpen} onOpenChange={setCommandOpen} title="Search or jump to" description="Pages, sites and actions">
      <Command>
        <CommandInput placeholder="Search or jump to…" />
        <CommandList>
          <CommandEmpty>Nothing matches.</CommandEmpty>
          <CommandGroup heading="Jump to">
            {pages.map((p) => (
              <CommandItem key={p.path} value={`go ${p.label}`} onSelect={() => go(`${p.path ? `${base}/${p.path}` : base}${site ? carried : ""}`)}>
                <p.icon />
                {p.label}
                {p.shortcut && <CommandShortcut>{p.shortcut.toUpperCase()}</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Sites">
            {org.clients.flatMap((c) =>
              c.sites.map((s) => (
                <CommandItem
                  key={s.id}
                  value={`site ${s.primaryHost} ${c.implicit ? "" : c.name}`}
                  onSelect={() => go(`/${org.slug}/${s.primaryHost}${carriedQuery(new URLSearchParams(search), { otherSite: s.id !== site?.id })}`)}
                >
                  <HealthIcon health={s.health} />
                  {s.primaryHost}
                  {!c.implicit && <span className="text-xs text-muted-foreground">{c.name}</span>}
                </CommandItem>
              )),
            )}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Actions">
            {logDecision && (
              <CommandItem
                value="log a change decision"
                onSelect={() => {
                  setCommandOpen(false);
                  logDecision.open();
                }}
              >
                <Flag />
                Log a change
                <CommandShortcut>D</CommandShortcut>
              </CommandItem>
            )}
            <CommandItem
              value="copy link to this view"
              onSelect={async () => {
                setCommandOpen(false);
                await navigator.clipboard.writeText(`${window.location.origin}${pathname}${window.location.search}`);
                toast.success("Link copied. It opens this view with the same range and filters.");
              }}
            >
              <Link2 />
              Copy link to this view
            </CommandItem>
            <CommandItem
              value="toggle theme dark light"
              onSelect={() => {
                setTheme(resolvedTheme === "dark" ? "light" : "dark");
                setCommandOpen(false);
              }}
            >
              {resolvedTheme === "dark" ? <Sun /> : <Moon />}
              Switch to {resolvedTheme === "dark" ? "light" : "dark"} theme
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
