"use client";

import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LogDecisionProvider } from "@/components/decisions/log-decision";
import type { Scope } from "@/lib/data/types";
import { AppSidebar } from "./app-sidebar";
import { CommandMenu } from "./command-menu";
import { ShellProvider, type ShellUser } from "./shell-context";
import { TopBar } from "./top-bar";

// The signed-in frame (W1): collapsible sidebar (⌘B, state in a cookie),
// top bar, ⌘K, and "Log a change" from anywhere on a site. 240 px expanded,
// 56 px as icons (03 §8).

export function AppShell({ scope, user, sidebarOpen, children }: { scope: Scope; user: ShellUser; sidebarOpen: boolean; children: React.ReactNode }) {
  return (
    <ShellProvider scope={scope} user={user}>
      <LogDecisionProvider>
        <TooltipProvider delay={300}>
          <SidebarProvider defaultOpen={sidebarOpen} style={{ "--sidebar-width": "15rem", "--sidebar-width-icon": "3.5rem" } as React.CSSProperties}>
            <AppSidebar />
            <SidebarInset className="min-w-0">
              <TopBar />
              {children}
            </SidebarInset>
            <CommandMenu />
          </SidebarProvider>
        </TooltipProvider>
      </LogDecisionProvider>
    </ShellProvider>
  );
}
