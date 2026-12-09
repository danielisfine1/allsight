// A site's hosts (uiux 04 D5 General; contract-for-ui §4a): add one, archive
// one, make another the primary. Pages are keyed by host + path (url_norm@1),
// with the hosts that merge (www and the apex, by default) folded into the
// primary host, so changing the primary host re-keys the pages that were
// filed under the old one, in place: page ids stay, so every fact, rollup
// and decision that points at a page keeps pointing at it. The new keys are
// exactly what url_norm@1 now gives the same URLs (url-norm.ts; the test
// checks), and the old primary host merges into the new one from then on.
// It replaces what used to be a by-hand database change.

import { currentProfile } from "../answers/profile.ts";
import { pgCode, pgConstraint, RequestError } from "../http.ts";
import { siteRules } from "../pages.ts";
import { hostTaken } from "../routes/sites.ts";
import type { Tx } from "../tenant.ts";
import { normalizeHost } from "../url-norm.ts";

const MAX_HOSTS = 20;

type SiteKey = { clientId: string; siteId: string };

async function rules(tx: Tx, site: SiteKey) {
  // Locks the site's hosts, so two changes to them can't interleave.
  await tx.query("select host from core.site_hosts where client_id = $1 and site_id = $2 for update", [site.clientId, site.siteId]);
  const found = await siteRules(tx, site.siteId);
  if (!found) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
  return found;
}

/**
 * The analysis profile lists the site's hosts (own citations are matched
 * against them): a stored profile gets a new version with the hosts as they
 * are now. A site nobody set up keeps its default, which reads them live.
 */
async function refreshProfileHosts(tx: Tx, site: SiteKey, userId: string) {
  const stored = await tx.query<{ snapshot: { siteHosts: string[] } }>(
    "select snapshot from core.analysis_profiles where client_id = $1 and site_id = $2 order by version desc limit 1",
    [site.clientId, site.siteId],
  );
  if (!stored.rows[0]) return;
  const hosts = (await tx.query<{ host: string }>(
    "select host from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null order by is_primary desc, host",
    [site.clientId, site.siteId],
  )).rows.map((r) => r.host);
  const current = await currentProfile(tx, site.clientId, site.siteId);
  if (JSON.stringify([...current.profile.siteHosts].sort()) === JSON.stringify([...hosts].sort())) return;
  const snapshot: Partial<typeof current.profile> = { ...current.profile };
  delete snapshot.id;
  await tx.query(
    `insert into core.analysis_profiles (client_id, site_id, version, snapshot, created_by)
     select $1, $2, coalesce(max(version), 0) + 1, $3, $4 from core.analysis_profiles where client_id = $1 and site_id = $2`,
    [site.clientId, site.siteId, { ...snapshot, siteHosts: hosts }, userId],
  );
}

/** Adds a host to the site (or brings back an archived one). Its pages stay apart unless it merges into the primary host. */
export async function addHost(tx: Tx, site: SiteKey, input: { host: string; mergeIntoPrimary: boolean; userId: string }) {
  const host = normalizeHost(input.host);
  const current = await rules(tx, site);
  if (current.hosts.some((h) => h.host === host)) throw new RequestError(409, "host_exists", `${host} is already one of this site's hosts.`);
  if (current.hosts.length >= MAX_HOSTS) throw new RequestError(409, "too_many_hosts", `A site can have up to ${MAX_HOSTS} hosts.`);
  try {
    await tx.query(
      `insert into core.site_hosts (client_id, site_id, host, is_primary, merge_into_primary)
       values ($1, $2, $3, false, $4)
       on conflict (client_id, site_id, host) do update
         set archived_at = null, is_primary = false, merge_into_primary = excluded.merge_into_primary, created_at = now()`,
      [site.clientId, site.siteId, host, input.mergeIntoPrimary],
    );
  } catch (err) {
    throw hostTaken(err);
  }
  await refreshProfileHosts(tx, site, input.userId);
  return { host };
}

/** Archives a host that isn't the primary one; its pages stay, and it's free for another site. */
export async function archiveHost(tx: Tx, site: SiteKey, input: { host: string; userId: string }) {
  const host = normalizeHost(input.host);
  const current = await rules(tx, site);
  const found = current.hosts.find((h) => h.host === host);
  if (!found) throw new RequestError(404, "not_found", `${host} isn't one of this site's hosts.`);
  if (found.isPrimary) throw new RequestError(409, "primary_host", `${host} is the primary host. Make another host primary first.`);
  await tx.query("update core.site_hosts set archived_at = now() where client_id = $1 and site_id = $2 and host = $3", [site.clientId, site.siteId, host]);
  await refreshProfileHosts(tx, site, input.userId);
  return { host };
}

/**
 * Makes one of the site's hosts the primary host and re-keys, in place, the
 * pages filed under the old one (url_key and url_hash, host + path as
 * url_norm@1 builds them). Refuses, changing nothing, when a page would land
 * on a key another page already has (both hosts were kept apart and served
 * the same path): those need merging, which is a rebuild.
 */
export async function makePrimary(tx: Tx, site: SiteKey, input: { host: string; userId: string }): Promise<{ primaryHost: string; previousHost: string; rekeyed: number }> {
  const host = normalizeHost(input.host);
  const current = await rules(tx, site);
  const target = current.hosts.find((h) => h.host === host);
  if (!target) throw new RequestError(404, "not_found", `${host} isn't one of this site's hosts. Add it first.`);
  const old = current.primaryHost;
  if (host === old) return { primaryHost: host, previousHost: old, rekeyed: 0 };

  const rekey = "$4 || substr(p.url_key, char_length($3) + 1)";
  const clash = await tx.query<{ n: number }>(
    `select count(*)::int as n from core.pages p
       join core.pages q on q.client_id = p.client_id and q.site_id = p.site_id and q.url_key = ${rekey}
      where p.client_id = $1 and p.site_id = $2 and p.host = $3`,
    [site.clientId, site.siteId, old, host],
  );
  if (clash.rows[0]!.n) {
    throw new RequestError(
      409,
      "pages_conflict",
      `${clash.rows[0]!.n} page${clash.rows[0]!.n === 1 ? "" : "s"} exist both on ${old} and on ${host}, so the two can't become one host yet. Nothing was changed.`,
    );
  }

  // The old primary merges into the new one; hosts that merged keep merging, now into the new one.
  await tx.query("update core.site_hosts set is_primary = false, merge_into_primary = true where client_id = $1 and site_id = $2 and host = $3", [
    site.clientId,
    site.siteId,
    old,
  ]);
  await tx.query("update core.site_hosts set is_primary = true, merge_into_primary = false where client_id = $1 and site_id = $2 and host = $3", [
    site.clientId,
    site.siteId,
    host,
  ]);
  let rekeyed = 0;
  try {
    const result = await tx.query(
      `update core.pages p
          set host = $4,
              url_key = ${rekey},
              url_hash = substring(sha256(convert_to(${rekey}, 'UTF8')) from 1 for 16)
        where p.client_id = $1 and p.site_id = $2 and p.host = $3`,
      [site.clientId, site.siteId, old, host],
    );
    rekeyed = result.rowCount ?? 0;
  } catch (err) {
    // A page added between the check and the update.
    if (pgCode(err) === "23505" && pgConstraint(err) === "pages_client_id_site_id_url_hash_key") {
      throw new RequestError(409, "pages_conflict", "A page appeared on both hosts meanwhile. Nothing was changed: try again.");
    }
    throw err;
  }
  await refreshProfileHosts(tx, site, input.userId);
  return { primaryHost: host, previousHost: old, rekeyed };
}
