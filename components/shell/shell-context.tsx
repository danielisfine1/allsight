"use client";

import { useParams } from "next/navigation";
import { createContext, useCallback, useContext, useState } from "react";
import type { Client, Organization, Scope, Site } from "@/lib/data/types";

// What the shell knows: who's signed in, every org / client / site they can
// see, and which ones the URL points at (/[org]/[site host]).

export type ShellUser = { name: string; email: string };

type Shell = {
  scope: Scope;
  user: ShellUser;
  org: Organization;
  client: Client | null;
  site: Site | null;
  /** "/acme" and "/acme/bakery.com". */
  orgBase: string;
  siteBase: string | null;
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
  /** Names a page gives its own breadcrumb (an entity's title instead of its id), by href. */
  crumbLabels: Record<string, string>;
  setCrumbLabel: (href: string, label: string) => void;
};

const ShellContext = createContext<Shell | null>(null);

export function ShellProvider({ scope, user, children }: { scope: Scope; user: ShellUser; children: React.ReactNode }) {
  const params = useParams<{ org: string; site?: string }>();
  const [commandOpen, setCommandOpen] = useState(false);
  const [crumbLabels, setCrumbLabels] = useState<Record<string, string>>({});
  const setCrumbLabel = useCallback((href: string, label: string) => setCrumbLabels((c) => (c[href] === label ? c : { ...c, [href]: label })), []);
  const org = scope.organizations.find((o) => o.slug === params.org) ?? scope.organizations[0];
  const host = params.site ? decodeURIComponent(params.site) : null;
  const client = (host && org.clients.find((c) => c.sites.some((s) => s.primaryHost === host))) || null;
  const site = client?.sites.find((s) => s.primaryHost === host) ?? null;
  const orgBase = `/${org.slug}`;
  return (
    <ShellContext.Provider
      value={{ scope, user, org, client, site, orgBase, siteBase: site ? `${orgBase}/${site.primaryHost}` : null, commandOpen, setCommandOpen, crumbLabels, setCrumbLabel }}
    >
      {children}
    </ShellContext.Provider>
  );
}

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell must be used inside ShellProvider.");
  return shell;
}

