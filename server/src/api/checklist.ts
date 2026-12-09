// The setup checklist (09 §2.1) for one site, from what the server knows:
// steps that complete themselves, each with what it unlocks and where to do
// it. The sidebar's "Setup · n left" and the capabilities' setup counts come
// from the same list (setupCounts), so they always agree.
//
//   required     the website (done once it exists), the brand names (a
//                profile someone saved), prompts (waiting until a run is
//                analysed) and a crawler source: server logs (D20) or
//                Cloudflare (waiting while nothing has arrived yet)
//   recommended  competitors, and at least one decision
//   optional     Cloudflare next to server logs, GA4 (waiting while its
//                history imports) and the tracking tag
//
// "waiting" counts as done: the user's part is done and AllSight is working.
// Links are under the site's base path (/[org]/[host]), which the web app
// sends; the brand step is the add-site wizard's last step, at the
// organization's level.

import { defaultProfile } from "../answers/profile.ts";
import type { Tx } from "../tenant.ts";
import type { Checklist, ChecklistItem, SiteCapabilities } from "./contract.ts";
import type { SiteInfo, Statuses } from "./sources.ts";
import { tagChecklistItem } from "../tag/status.ts";

type Facts = {
  name: string;
  hosts: string[];
  saved: { brands: Array<{ name: string; aliases?: Array<{ text: string }> }>; competitors: Array<{ name: string }> } | null;
  prompts: number;
  decisions: number;
  keys: number;
};

async function facts(tx: Tx, site: SiteInfo): Promise<Facts> {
  const { rows } = await tx.query<Omit<Facts, "hosts"> & { hosts: string[] }>(
    `select s.name,
            (select array_agg(h.host order by h.is_primary desc, h.host) from core.site_hosts h
              where h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null) as hosts,
            (select a.snapshot from core.analysis_profiles a
              where a.client_id = s.client_id and a.site_id = s.site_id and a.created_by is not null
              order by a.version desc limit 1) as saved,
            (select count(*)::int from core.prompts p where p.client_id = s.client_id and p.site_id = s.site_id and p.status = 'active') as prompts,
            (select count(*)::int from core.decisions d where d.client_id = s.client_id and d.site_id = s.site_id and d.deleted_at is null) as decisions,
            (select count(*)::int from core.ingest_keys k where k.client_id = s.client_id and k.site_id = s.site_id and k.revoked_at is null) as keys
       from core.sites s where s.client_id = $1 and s.site_id = $2`,
    [site.clientId, site.siteId],
  );
  return rows[0]!;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The checklist for a site. base: the site's path in the web app, "/[org]/[host]" ("" when only the counts matter). */
export async function buildChecklist(tx: Tx, site: SiteInfo, statuses: Statuses, base: string): Promise<Checklist> {
  const f = await facts(tx, site);
  const orgBase = base.split("/").slice(0, 2).join("/");
  const wizard = `${orgBase}/new-site?site=${site.primaryHost}&step=brand`;
  const { logs, cloudflare, prompt_runs: runs, ga4 } = statuses;

  const names = f.saved ? f.saved.brands.flatMap((b) => [b.name, ...(b.aliases ?? []).map((a) => a.text)]) : [];
  const fallback = defaultProfile({ name: f.name, hosts: f.hosts, primaryHost: site.primaryHost }).brands[0]!.name;
  const competitors = f.saved?.competitors ?? [];

  // A crawler source: the site's own logs first (D20), else Cloudflare.
  const cfLive = cloudflare.status !== "not_connected" && cloudflare.status !== "connecting";
  let crawl: Pick<ChecklistItem, "state" | "detail">;
  if (logs.status !== "not_connected") {
    crawl =
      logs.status === "awaiting_first_data" || logs.status === "backfilling"
        ? { state: "waiting", detail: logs.note ?? "Waiting for the collector's first event." }
        : { state: "done", detail: `Server logs${logs.status === "stale" ? `: ${logs.note ?? "the collector has gone quiet"}` : ", measured by AllSight's collector"}.` };
  } else if (cfLive) {
    crawl = cloudflare.status === "backfilling" ? { state: "waiting", detail: cloudflare.note ?? "Importing Cloudflare's history." } : { state: "done", detail: "Cloudflare's analytics (reported). Server logs would measure every request." };
  } else {
    crawl = { state: "todo", detail: "Install AllSight's collector on the site (the BD widget or @allsight/next), or connect Cloudflare if the site is behind it." };
  }

  const items: ChecklistItem[] = [
    {
      id: "website",
      label: "Add the website",
      level: "required",
      state: "done",
      detail: `${site.primaryHost}${f.hosts.length > 1 ? ` and ${plural(f.hosts.length - 1, "more hostname")}` : ""} · days start at midnight ${site.timezone.replace("_", " ")}`,
      unlocks: "Everything else: data is kept per site.",
    },
    {
      id: "brand",
      label: "Name your brand",
      level: "required",
      state: names.length ? "done" : "todo",
      detail: names.length
        ? `Answers are matched against ${names.slice(0, 3).join(", ")}`
        : `Answers are matched against ${fallback}, the site's name, until you add the names people use.`,
      unlocks: "Mentions: whether AI answers name you.",
      ...(names.length ? {} : { action: { label: "Add brand names", href: wizard } }),
    },
    {
      id: "prompts",
      label: "Add prompts to test",
      level: "required",
      state: !f.prompts ? "todo" : runs.status === "awaiting_first_data" || runs.status === "provider_error" ? "waiting" : "done",
      detail: f.prompts
        ? `${plural(f.prompts, "active prompt")}${runs.status === "awaiting_first_data" || runs.status === "provider_error" ? ` · ${runs.note ?? "first answers being collected"}` : ""}`
        : "Add the questions your customers ask AI assistants.",
      unlocks: "Mentioned and cited rates, and the full answers behind them.",
      action: { label: f.prompts ? "Open prompts" : "Add prompts", href: `${base}/answers/prompts` },
    },
    {
      id: "logs",
      label: "Collect AI crawler traffic",
      level: "required",
      ...crawl,
      unlocks: "Every AI crawler request, which pages they fetch, and the status codes they get.",
      action: { label: crawl.state === "todo" ? (f.keys ? "Finish the install" : "Set up server logs") : "View", href: `${base}/setup/sources/logs` },
    },
    {
      id: "decisions",
      label: "Log your recent changes",
      level: "recommended",
      state: f.decisions ? "done" : "todo",
      detail: f.decisions ? `${f.decisions} logged` : "Changes to robots.txt, content or schema in the last few months.",
      unlocks: "Markers on every chart, and before / after evidence for each change.",
      action: { label: f.decisions ? "Open decisions" : "Log a change", href: `${base}/decisions` },
    },
    {
      id: "competitors",
      label: "Add competitors",
      level: "recommended",
      state: competitors.length ? "done" : "todo",
      detail: competitors.length ? competitors.map((c) => c.name).join(", ") : "The businesses AI answers recommend instead of you.",
      unlocks: "Who else is named in each answer, highlighted in the response inspector.",
      ...(competitors.length ? {} : { action: { label: "Add competitors", href: wizard } }),
    },
    {
      id: "cloudflare",
      label: "Connect Cloudflare",
      level: "optional",
      state: cloudflare.status === "backfilling" ? "waiting" : cfLive ? "done" : "todo",
      detail: cfLive
        ? `Connected${cloudflare.note ? `: ${cloudflare.note}` : ""}`
        : "For a site behind Cloudflare: a read-only API token adds the 31 days of history Cloudflare keeps, and the cache hits and edge blocks your server never sees.",
      unlocks: "Cloudflare's view of AI crawlers, with no install.",
      action: { label: cfLive ? "View" : "Connect", href: `${base}/setup/sources/cloudflare` },
    },
    {
      id: "ga4",
      label: "Connect Google Analytics 4",
      level: "optional",
      state: ga4.status === "backfilling" ? "waiting" : ga4.status !== "not_connected" ? "done" : "todo",
      detail:
        ga4.status === "not_connected"
          ? "Sign in with a Google account that can read the site's GA4 property and pick it. Read-only."
          : `Connected${ga4.note ? `: ${ga4.note}` : ""}`,
      unlocks: "AI-referred visits, landing pages and key events, with history from day one.",
      action: { label: ga4.status === "not_connected" ? "Connect" : "View", href: `${base}/setup/sources/ga4` },
    },
    // W5-H: the tracking tag (beta).
    await tagChecklistItem(tx, site, base),
  ];
  const counts: Checklist["counts"] = { required: { done: 0, total: 0 }, recommended: { done: 0, total: 0 }, optional: { done: 0, total: 0 } };
  for (const item of items) {
    counts[item.level].total++;
    if (item.state !== "todo") counts[item.level].done++;
  }
  return { items, counts };
}

/** The required and recommended steps, as the sidebar and the capabilities count them. */
export function setupCounts({ counts }: Checklist): SiteCapabilities["setup"] {
  return {
    done: counts.required.done + counts.recommended.done,
    total: counts.required.total + counts.recommended.total,
    required: counts.required.total,
    requiredDone: counts.required.done,
  };
}
