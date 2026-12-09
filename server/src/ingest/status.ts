// A site's log collection, for the setup screens: is the collector sending
// ("receiving", "silent for N hours", "never seen"), which collector and
// version, the last test event, and the cPanel archive's state.
//
// "Verify installation" (D23, ingest-event-v1 §Status):
//   BD widget       calls the widget's status action on the site with the
//                   site's key (from the vault): its version and self-checks;
//                   then its test action, and waits a few seconds for that
//                   test event to come back through the collector and worker
//   @allsight/next  sends a test event at startup (ALLSIGHT_VERIFY=1); this
//                   reports the last one seen
// Calls go to the site's own hosts only, over HTTPS, to public addresses
// (outbound.ts), and follow redirects only between the site's hosts.

import { RequestError } from "../http.ts";
import { log } from "../log.ts";
import { OutboundError } from "../outbound.ts";
import { widgetFetch } from "../providers.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";
import { readIngestKey } from "../vault.ts";
import { readKeys, toKey } from "./keys.ts";

const RECEIVING_WITHIN_MS = 2 * 3_600_000;

export type CollectorHealth = {
  state: "no_key" | "never_seen" | "receiving" | "silent";
  /** "receiving", "silent for 5 hours", "never seen", "no key yet". */
  label: string;
  lastEventAt: Date | null;
  silentHours: number | null;
  collector: { name: string; version: string | null; platform: string | null } | null;
  lastTestAt: Date | null;
};

export function collectorHealth(keys: Array<Pick<ReturnType<typeof toKey>, "lastUsedAt" | "lastTestAt" | "revokedAt" | "collector">>, now = new Date()): CollectorHealth {
  const live = keys.filter((k) => !k.revokedAt);
  const latest = [...live].sort((a, b) => (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0))[0];
  const lastTestAt = live.map((k) => k.lastTestAt).filter((t): t is Date => t !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const base = { lastEventAt: latest?.lastUsedAt ?? null, collector: latest?.collector ?? null, lastTestAt };
  if (!live.length) return { ...base, state: "no_key", label: "no key yet", silentHours: null };
  if (!latest?.lastUsedAt) return { ...base, state: "never_seen", label: "never seen", silentHours: null };
  const silent = now.getTime() - latest.lastUsedAt.getTime();
  if (silent <= RECEIVING_WITHIN_MS) return { ...base, state: "receiving", label: "receiving", silentHours: 0 };
  const hours = Math.floor(silent / 3_600_000);
  return { ...base, state: "silent", label: `silent for ${hours} hour${hours === 1 ? "" : "s"}`, silentHours: hours };
}

async function archiveState(tx: Tx, clientId: string, siteId: string) {
  const { rows } = await tx.query<{
    connection_id: string;
    status: string;
    status_note: string | null;
    external_name: string;
    last_sync_at: Date | null;
    files: Array<{ name: string; coversFrom: string | null; coversTo: string | null; status: string; error: string | null }>;
  }>(
    `select c.connection_id, c.status, c.status_note, c.external_name, c.last_sync_at,
            coalesce((select json_agg(json_build_object('name', f.file_name, 'coversFrom', f.covers_from, 'coversTo', f.covers_to,
                                                         'status', f.status, 'error', f.error) order by f.month desc)
                        from ops.archive_files f where f.client_id = c.client_id and f.connection_id = c.connection_id), '[]') as files
       from core.connections c
      where c.client_id = $1 and c.site_id = $2 and c.source = 'logs' and c.disconnected_at is null
      order by c.created_at desc limit 1`,
    [clientId, siteId],
  );
  const r = rows[0];
  return r
    ? { connectionId: r.connection_id, status: r.status, statusNote: r.status_note, host: r.external_name, lastPullAt: r.last_sync_at, files: r.files }
    : null;
}

async function counters(tx: Tx, clientId: string, siteId: string) {
  const { rows } = await tx.query(
    `select coalesce(sum(accepted), 0)::int as accepted, coalesce(sum(duplicates), 0)::int as duplicates, coalesce(sum(tests), 0)::int as tests,
            coalesce(sum(off_site), 0)::int as "offSite", coalesce(sum(not_ai), 0)::int as "notAi", coalesce(sum(out_of_range), 0)::int as "outOfRange"
       from ops.ingest_counters where client_id = $1 and site_id = $2 and hour >= now() - interval '24 hours'`,
    [clientId, siteId],
  );
  return rows[0] as Record<string, number>;
}

/** POST /internal/ingest/status { userId, siteId } */
export async function ingestStatus(input: { userId: string; siteId: string }, now = new Date()) {
  return withTenant(input.userId, { siteId: input.siteId, roles: READ }, async (tx, { clientId, access }) => {
    const role = access.clients.get(clientId!)!.role;
    const keys = (await readKeys(tx, clientId!, input.siteId)).map((row) => toKey(row, role === "client_viewer"));
    return {
      role,
      collector: collectorHealth(keys, now),
      keys,
      last24h: await counters(tx, clientId!, input.siteId),
      archive: await archiveState(tx, clientId!, input.siteId),
    };
  });
}

// Verify installation ----------------------------------------------------------

const WIDGET = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const MAX_ANSWER_BYTES = 64 * 1024;

type WidgetCall = { ok: boolean; httpStatus: number | null; body: unknown; error: string | null };

async function callWidget(hosts: string[], primaryHost: string, widget: string, action: string, key: string): Promise<WidgetCall> {
  const doFetch = widgetFetch();
  let url = new URL(`https://${primaryHost}/api/widget/json/get/${widget}?action=${action}`);
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const res = await doFetch(url, {
        // Both headers: some hosts (behind Cloudflare, for one) drop Authorization
        // before PHP; the widget accepts X-AllSight-Key as the fallback.
        headers: { authorization: `Bearer ${key}`, "x-allsight-key": key, accept: "application/json", "user-agent": "AllSight-Verify/1.0 (+https://allsight.io)" },
        redirect: "manual",
        signal: AbortSignal.timeout(8_000),
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const next = new URL(res.headers.get("location") ?? "", url);
        // The key only ever goes to the site's own hosts, over HTTPS.
        if (next.protocol !== "https:" || !hosts.includes(next.hostname)) {
          return { ok: false, httpStatus: res.status, body: null, error: `The site redirected to ${next.origin}, which isn't one of its hosts.` };
        }
        url = next;
        continue;
      }
      const text = (await res.text()).slice(0, MAX_ANSWER_BYTES);
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      if (!res.ok) return { ok: false, httpStatus: res.status, body, error: `The widget answered ${res.status}.` };
      if (body === null) return { ok: false, httpStatus: res.status, body, error: "The widget's answer isn't JSON: is the widget installed under this name?" };
      return { ok: true, httpStatus: res.status, body, error: null };
    }
    return { ok: false, httpStatus: null, body: null, error: "Too many redirects." };
  } catch (err) {
    if (err instanceof OutboundError) return { ok: false, httpStatus: null, body: null, error: err.message };
    const reason = err instanceof Error && err.name === "TimeoutError" ? "didn't answer within 8 seconds" : "couldn't be reached";
    return { ok: false, httpStatus: null, body: null, error: `The site ${reason}.` };
  }
}

/** The status answer's fields (contract §Status), wherever BD's JSON API put them. */
function widgetStatus(body: unknown) {
  const top = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const o = (["name", "version", "checks"].some((k) => k in top) ? top : ((top.data ?? top.result ?? {}) as Record<string, unknown>)) ?? {};
  const checks = o.checks && typeof o.checks === "object" ? (o.checks as Record<string, unknown>) : {};
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : null);
  return {
    name: text(o.name),
    version: text(o.version),
    checks: Object.fromEntries(Object.entries(checks).filter(([, v]) => typeof v === "boolean").slice(0, 20)) as Record<string, boolean>,
    lastSendOkAt: text(o.last_send_ok_at),
    failures: typeof o.failures === "number" ? o.failures : null,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** POST /internal/ingest/verify { userId, siteId, keyId?, collector?, widget?, waitMs? } */
export async function verifyInstallation(input: {
  userId: string;
  siteId: string;
  keyId?: string;
  collector?: "bd-widget" | "allsight-next";
  widget?: string;
  waitMs?: number;
}) {
  const widget = input.widget ?? "allsight-collector";
  if (!WIDGET.test(widget)) throw new RequestError(400, "invalid_input", "widget must be the BD widget's name, such as allsight-collector.");
  const waitMs = Math.min(Math.max(input.waitMs ?? 8_000, 0), 15_000);

  const prepared = await withTenant(input.userId, { siteId: input.siteId, roles: EDIT }, async (tx, { clientId }) => {
    const keys = (await readKeys(tx, clientId!, input.siteId)).filter((k) => !k.revoked_at);
    const row = input.keyId ? keys.find((k) => k.key_id === input.keyId) : keys[0];
    if (!row) throw new RequestError(404, "not_found", input.keyId ? "No such live key on this site." : "This site has no ingest key yet: create one first.");
    const { rows: hosts } = await tx.query<{ host: string; is_primary: boolean }>(
      "select host, is_primary from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null",
      [clientId, input.siteId],
    );
    const secret = await readIngestKey(tx, clientId!, row.key_id);
    return { clientId: clientId!, key: toKey(row), secret, hosts };
  });

  const collector = input.collector ?? (prepared.key.collector?.name === "allsight-next" ? "allsight-next" : "bd-widget");
  if (collector === "allsight-next") {
    return {
      keyId: prepared.key.id,
      collector,
      widget: null,
      test: { requested: false, requestedAt: null, arrived: Boolean(prepared.key.lastTestAt), arrivedAt: prepared.key.lastTestAt },
      note: prepared.key.lastTestAt
        ? "The last test event the library sent at startup (ALLSIGHT_VERIFY=1)."
        : "No test event yet: start the app once with ALLSIGHT_VERIFY=1 set.",
    };
  }

  if (!prepared.secret) throw new RequestError(409, "no_credentials", "This key's copy isn't in the vault; create a new key.");
  const key = prepared.secret.reveal().key;
  // The site's hosts, plus www. or bare forms of them: BD redirects between the two.
  const hosts = [...new Set(prepared.hosts.flatMap((h) => [h.host, h.host.startsWith("www.") ? h.host.slice(4) : `www.${h.host}`]))];
  const primary = prepared.hosts.find((h) => h.is_primary)?.host ?? prepared.hosts[0]!.host;

  const status = await callWidget(hosts, primary, widget, "status", key);
  const requestedAt = new Date();
  const test = status.ok ? await callWidget(hosts, primary, widget, "test", key) : null;
  let arrivedAt: Date | null = null;
  if (test?.ok) {
    // The test event travels widget → collector → queue → worker; give it a few seconds.
    for (const deadline = Date.now() + waitMs; ; ) {
      const row = await withTenant(input.userId, { siteId: input.siteId, roles: READ }, async (tx) => {
        const { rows } = await tx.query<{ last_test_at: Date | null }>("select last_test_at from core.ingest_keys where client_id = $1 and key_id = $2", [
          prepared.clientId,
          prepared.key.id,
        ]);
        return rows[0];
      });
      // A second of slack: the collector's clock stamped it.
      if (row?.last_test_at && row.last_test_at.getTime() >= requestedAt.getTime() - 1_000) {
        arrivedAt = row.last_test_at;
        break;
      }
      if (Date.now() >= deadline) break;
      await sleep(500);
    }
  }
  if (!status.ok) log.info(`verify ${input.siteId}: widget status failed: ${status.error}`);
  return {
    keyId: prepared.key.id,
    collector,
    widget: status.ok
      ? { reachable: true, httpStatus: status.httpStatus, ...widgetStatus(status.body), error: null }
      : { reachable: false, httpStatus: status.httpStatus, name: null, version: null, checks: {}, lastSendOkAt: null, failures: null, error: status.error },
    test: {
      requested: Boolean(test?.ok),
      requestedAt: test ? requestedAt : null,
      arrived: arrivedAt !== null,
      arrivedAt,
      error: test && !test.ok ? test.error : null,
    },
    note: !status.ok
      ? "The widget didn't answer: check it is installed and saved, and that its key matches this one."
      : arrivedAt
        ? "Installed: the widget answered and its test event arrived."
        : "The widget answered, but its test event hasn't arrived yet: check the ingest URL in the widget, then verify again.",
  };
}
