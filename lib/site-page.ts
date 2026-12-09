import "server-only";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { findSite, getCapabilities, getScope } from "@/lib/data";
import type { SiteCapabilities } from "@/lib/data/types";
import { todayIn, type IsoDate } from "./dates";
import { carriedQuery, parseViewState, resolveCompare, resolveGrain, resolveRange, withAutoToday, type ResolvedRange, type ViewState } from "./url-state";

// What every site section page starts with: the session, the site the URL
// names (404 when this user can't see it), the view state in the URL and the
// dates it resolves to in the site's timezone.

export async function loadSitePage(params: Promise<{ org: string; site: string }>, searchParams?: Promise<Record<string, string | string[] | undefined>>) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org: orgSlug, site: host } = await params;
  const found = findSite(await getScope(session.user.id), orgSlug, decodeURIComponent(host));
  if (!found) notFound();
  const raw = (await searchParams) ?? {};
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) for (const v of [value ?? []].flat()) search.append(key, v);
  const today = todayIn(found.site.timezone);
  const capabilities = await getCapabilities(session.user.id, found.site.id);
  const earliest = capabilities.sources.map((s) => s.historyFrom).filter((d): d is IsoDate => !!d).sort()[0];
  const state = withAutoToday(parseViewState(search), today, earliest);
  const range = resolveRange(state, today, earliest);
  const compare = resolveCompare(state.cmp, range);
  return {
    userId: session.user.id,
    ...found,
    siteBase: `/${found.org.slug}/${found.site.primaryHost}`,
    ref: { org: found.org.slug, host: found.site.primaryHost },
    search,
    raw,
    state,
    today,
    range,
    compare,
    grain: resolveGrain(state.grain, range),
    carried: carriedQuery(search),
    capabilities,
  };
}

export type SitePage = Awaited<ReturnType<typeof loadSitePage>> & { state: ViewState; range: ResolvedRange; capabilities: SiteCapabilities };

/** One query-string value, or a default. */
export function param(raw: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const v = raw[key];
  return Array.isArray(v) ? v[0] : v;
}
