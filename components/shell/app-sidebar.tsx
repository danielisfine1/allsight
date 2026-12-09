"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { CircleQuestionMark, Search } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import { carriedQuery } from "@/lib/url-state";
import { ContextSwitcher } from "./context-switcher";
import { LogoMark } from "./logo";
import { ORG_NAV, SITE_FOOTER_NAV, SITE_NAV, type NavItem } from "./nav";
import { useShell } from "./shell-context";
import { ThemeToggle, UserMenu } from "./user-menu";

// The active item gets a filled background and a 2 px Verdigris leading bar,
// not colour alone; icons sit at ~65 % ink until active (03 §3.1, 06 §8).
const ITEM =
  "relative before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full data-active:before:bg-accent-brand [&_svg]:opacity-65 data-active:[&_svg]:opacity-100";

export function AppSidebar() {
  const { org, site, siteBase, orgBase, setCommandOpen } = useShell();
  const pathname = usePathname();
  const search = useSearchParams();
  // Site pages carry the site context (range, compare, cross-section filters) to each other (03 §6.3).
  const carried = site ? carriedQuery(new URLSearchParams(search)) : "";
  const base = siteBase ?? orgBase;
  const groups = site ? SITE_NAV : ORG_NAV
        // A client's own login (client_viewer) has no organization pages: no members, costs, settings or client list.
        .filter((g) => org.role !== "client_viewer" || !g.label)
        .map((g) => ({ ...g, items: g.items.filter((i) => i.path !== "clients" || (org.role !== "client_viewer" && (!org.clients.length || org.clients.some((c) => !c.implicit)))) }));

  function isActive(item: NavItem) {
    const href = item.path ? `${base}/${item.path}` : base;
    if (!item.path) return pathname === base;
    // "settings" shouldn't light up for "settings/members".
    const deeper = groups.flatMap((g) => g.items).some((other) => other !== item && other.path.startsWith(`${item.path}/`) && pathname.startsWith(`${base}/${other.path}`));
    return !deeper && (pathname === href || pathname.startsWith(`${href}/`));
  }

  function badge(item: NavItem): string | null {
    if (!site) return null;
    if (item.path === "decisions" && site.decisionsToReview) return `${site.decisionsToReview} to review`;
    const left = site.onboarding.total - site.onboarding.done;
    if (item.path === "setup" && left > 0) return `${left} left`;
    return null;
  }

  function item(i: NavItem) {
    const label = badge(i);
    return (
      <SidebarMenuItem key={i.path}>
        <SidebarMenuButton
          isActive={isActive(i)}
          tooltip={label ? `${i.label} · ${label}` : i.label}
          className={ITEM}
          render={<Link href={`${i.path ? `${base}/${i.path}` : base}${carried}`} />}
        >
          <i.icon />
          <span>{i.label}</span>
        </SidebarMenuButton>
        {label && <SidebarMenuBadge className="text-xs font-normal text-muted-foreground">{label}</SidebarMenuBadge>}
      </SidebarMenuItem>
    );
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-2">
        <div className="group-data-[collapsible=icon]:hidden">
          <ContextSwitcher />
        </div>
        <Link href={base} aria-label={`${site?.primaryHost ?? org.name}: Overview`} className="hidden size-8 items-center justify-center rounded-md group-data-[collapsible=icon]:flex">
          <LogoMark />
        </Link>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              variant="outline"
              tooltip="Search or jump to… (⌘K)"
              onClick={() => setCommandOpen(true)}
              className="text-muted-foreground"
            >
              <Search />
              <span>Search or jump to…</span>
              <Kbd className="ml-auto group-data-[collapsible=icon]:hidden">⌘K</Kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarSeparator className="mx-0" />
      <SidebarContent className="gap-0">
        {groups.map((group, i) => (
          <SidebarGroup key={group.label ?? i} className="py-1">
            {group.label && <SidebarGroupLabel className="h-7 text-2xs tracking-[0.04em] uppercase">{group.label}</SidebarGroupLabel>}
            <SidebarMenu>{group.items.map(item)}</SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="gap-1">
        {site && <SidebarMenu>{SITE_FOOTER_NAV.map(item)}</SidebarMenu>}
        <SidebarSeparator className="mx-0" />
        <div className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
          <UserMenu />
          <ThemeToggle />
          <Link
            href="/help"
            aria-label="Help"
            title="Help"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <CircleQuestionMark className="size-4" />
          </Link>
        </div>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
