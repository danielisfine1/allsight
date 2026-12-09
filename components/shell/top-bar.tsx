"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import { Bell, Link2, Search, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { ORG_SECTIONS, SITE_SECTIONS } from "./nav";
import { useShell } from "./shell-context";

const SUBSECTIONS: Record<string, string> = { prompts: "Prompts", runs: "Runs", citations: "Citations", competitors: "Competitors", sources: "Sources", cloudflare: "Cloudflare", members: "Members", usage: "Usage & cost" };

// Row 1 of the top bar (03 §3.4): where you are, search, the alerts inbox,
// share. The control bar (row 2) belongs to each page, because each page
// offers different filters (03 §6.2).

export function TopBar() {
  const { org, siteBase, orgBase, setCommandOpen, crumbLabels } = useShell();
  const pathname = usePathname();
  const base = siteBase ?? orgBase;
  const rest = pathname.startsWith(base) ? pathname.slice(base.length).split("/").filter(Boolean) : [];
  const sections = siteBase ? SITE_SECTIONS : ORG_SECTIONS;
  const crumbs = [
    { label: siteBase ? "Overview" : "Portfolio", href: base },
    ...rest.map((segment, i) => {
      const href = `${base}/${rest.slice(0, i + 1).join("/")}`;
      return { label: crumbLabels[href] ?? (i === 0 ? (sections[segment] ?? segment) : (SUBSECTIONS[segment] ?? decodeURIComponent(segment))), href };
    }),
  ];
  const alerts = org.clients.flatMap((c) => c.sites).filter((s) => s.health === "warning" || s.health === "critical").length;

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:px-6">
      <SidebarTrigger className="-ml-1.5" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((crumb, i) => (
            <Fragment key={crumb.href}>
              {i > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className="min-w-0">
                {i === crumbs.length - 1 ? (
                  <BreadcrumbPage className="truncate font-medium">{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={crumb.href} />} className="truncate">
                    {crumb.label}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setCommandOpen(true)}>
          <Search />
          <span className="hidden sm:inline">Search</span>
          <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
        </Button>
        <Link
          href={`${orgBase}/alerts`}
          aria-label={`Alerts: ${alerts} open`}
          className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Bell className="size-4" />
          {alerts > 0 && (
            <span aria-hidden className="absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground px-1 text-[0.625rem] font-semibold text-background tabular-nums">
              {alerts}
            </span>
          )}
        </Link>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
            <Share2 />
            <span className="hidden sm:inline">Share</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem
              onClick={async () => {
                await navigator.clipboard.writeText(window.location.href);
                toast.success("Link copied. It opens this view with the same range and filters.");
              }}
            >
              <Link2 /> Copy link to this view
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
