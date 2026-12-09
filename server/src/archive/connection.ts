// BD cPanel archive connections (D20, D23): an FTP account that can read the
// site's logs/ directory, its password encrypted in the vault (provider
// "ftp"). Prefer an FTP account restricted to logs/ (README, cPanel
// archives): the site's main FTP login reads the whole account, TLS keys and
// session files included (bd-agentic-dev-kit CPANEL_ACCOUNT_LAYOUT.md).
//
//   create   sign in, find the directory holding the site's -ssl_log-
//            archives ("logs" for a main account, "." for one restricted to
//            logs/), store the connection and the password, and queue the
//            first pull (this month and last), all before answering. The
//            same account again takes the new password and settings (the
//            fix for a refused sign-in); another account replaces the site's
//            connection (the old one is disconnected, its history kept)
//   check    sign in again now and queue a pull: the connection's health
//   get      the site's live connection, for the setup form
//   disconnect  stop pulling: the history stays, the password is deleted
//
// The password is used only in the server, never returned, logged or put in
// job data. Provider calls happen outside database transactions.

import { RequestError } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { ftpConnect } from "../providers.ts";
import { MANAGE, READ, withTenant, type Tx } from "../tenant.ts";
import { normalizeHost, UrlNormError } from "../url-norm.ts";
import { deleteSecret, readSecret, storeSecret } from "../vault.ts";
import { FtpError, type FtpTls } from "./ftp.ts";
import { archiveName } from "./parse.ts";
import { archiveHosts, readArchiveSettings, type ArchiveSecret } from "./pull.ts";

type Row = {
  connection_id: string;
  site_id: string;
  status: string;
  status_note: string | null;
  external_name: string;
  ftp_host: string;
  ftp_port: number;
  ftp_tls: FtpTls;
  ftp_user: string;
  directory: string;
  created_at: Date;
  checked_at: Date | null;
  last_sync_at: Date | null;
};

async function readRow(tx: Tx, clientId: string, connectionId: string): Promise<Row> {
  const { rows } = await tx.query<Row>(
    `select c.connection_id, c.site_id, c.status, c.status_note, c.external_name, a.ftp_host, a.ftp_port, a.ftp_tls, a.ftp_user, a.directory,
            c.created_at, c.checked_at, c.last_sync_at
       from core.connections c join core.archive_connections a on a.client_id = c.client_id and a.connection_id = c.connection_id
      where c.client_id = $1 and c.connection_id = $2`,
    [clientId, connectionId],
  );
  return rows[0]!;
}

/** What the UI sees of an archive connection. Never the password. */
export function toArchiveConnection(row: Row) {
  return {
    id: row.connection_id,
    siteId: row.site_id,
    source: "logs" as const,
    kind: "bd_cpanel_archive" as const,
    status: row.status,
    statusNote: row.status_note,
    ftp: { host: row.ftp_host, port: row.ftp_port, tls: row.ftp_tls, user: row.ftp_user, directory: row.directory },
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    lastPullAt: row.last_sync_at,
  };
}

export type ArchiveInput = {
  userId: string;
  siteId: string;
  host: unknown;
  port?: unknown;
  tls?: unknown;
  user: unknown;
  password: unknown;
  directory?: unknown;
};

function settings(input: ArchiveInput) {
  let host: string;
  try {
    host = normalizeHost(String(input.host ?? ""));
  } catch (err) {
    if (err instanceof UrlNormError) throw new RequestError(400, "invalid_input", "host must be the FTP server's name, such as ftp.example.com.");
    throw err;
  }
  const tls = (input.tls ?? "explicit") as FtpTls;
  if (!["explicit", "implicit", "none"].includes(tls)) throw new RequestError(400, "invalid_input", "tls is explicit, implicit or none.");
  const port = input.port ?? (tls === "implicit" ? 990 : 21);
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new RequestError(400, "invalid_input", "port is 1–65535.");
  const user = input.user;
  if (typeof user !== "string" || !user.trim() || user.length > 200 || /[\r\n]/.test(user)) throw new RequestError(400, "invalid_input", "user is the FTP account's name.");
  const password = input.password;
  if (typeof password !== "string" || !password || password.length > 500 || /[\r\n]/.test(password)) {
    throw new RequestError(400, "invalid_input", "password is the FTP account's password.");
  }
  const directory = input.directory;
  if (directory !== undefined && (typeof directory !== "string" || !directory || directory.length > 500 || /[\r\n]|\.\./.test(directory))) {
    throw new RequestError(400, "invalid_input", 'directory is where the archives are, such as "logs" or ".".');
  }
  return { host, port, tls, user: user.trim(), password, directory: directory as string | undefined };
}

/** An FTP failure as the error the caller sees. */
function ftpError(err: unknown): unknown {
  if (!(err instanceof FtpError)) return err;
  switch (err.kind) {
    case "auth":
      return new RequestError(400, "ftp_rejected", "The FTP server refused the user name or password.");
    case "tls":
      return new RequestError(400, "ftp_tls", `${err.message} Use the FTP server's own host name (cPanel's certificate is often the server's, such as dirapp79.directorysecure.com).`);
    case "not_found":
      return new RequestError(400, "ftp_not_found", err.message);
    default:
      return new RequestError(502, "ftp_unavailable", `The FTP server didn't answer properly: ${err.message}`);
  }
}

/** Signs in and finds the archives: the directory that has them and the files there for the site's hosts. */
async function probe(s: ReturnType<typeof settings>, siteHosts: string[]) {
  const hosts = archiveHosts(siteHosts);
  let client;
  try {
    client = await ftpConnect()({ host: s.host, port: s.port, tls: s.tls, user: s.user, password: s.password, timeoutMs: 20_000 });
    const candidates = s.directory ? [s.directory] : ["logs", "."];
    const seen: string[] = [];
    for (const directory of candidates) {
      let names: string[];
      try {
        names = (await client.list(directory)).filter((e) => e.type !== "dir").map((e) => e.name);
      } catch (err) {
        if (err instanceof FtpError && err.kind === "not_found") continue;
        throw err;
      }
      const archives = names.filter((n) => archiveName(n));
      seen.push(...archives);
      const mine = archives.filter((n) => hosts.includes(archiveName(n)!.host)).sort();
      if (mine.length || s.directory) return { directory, files: mine, otherArchives: archives.filter((n) => !mine.includes(n)).slice(0, 20) };
    }
    return { directory: s.directory ?? (seen.length ? "." : "logs"), files: [] as string[], otherArchives: seen.slice(0, 20) };
  } catch (err) {
    throw ftpError(err);
  } finally {
    await client?.close().catch(() => undefined);
  }
}

async function siteHosts(tx: Tx, clientId: string, siteId: string): Promise<string[]> {
  const { rows } = await tx.query<{ host: string }>("select host from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null", [
    clientId,
    siteId,
  ]);
  return rows.map((r) => r.host);
}

/** POST /internal/connections/bd-archive/create */
export async function createArchiveConnection(input: ArchiveInput) {
  const s = settings(input);
  // Who may connect this site comes first: nobody else gets to make us call an FTP server.
  const hosts = await withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, (tx, { clientId }) => siteHosts(tx, clientId!, input.siteId));
  const found = await probe(s, hosts);

  return withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const note = found.files.length ? null : `No -ssl_log- archives for ${hosts[0]} in "${found.directory}" yet; AllSight checks again daily.`;
    const status = found.files.length ? "backfilling" : "healthy";
    const externalId = `ftp://${s.user}@${s.host}:${s.port}/${found.directory}`;
    const { rows: live } = await tx.query<{ connection_id: string; external_id: string | null }>(
      "select connection_id, external_id from core.connections where client_id = $1 and site_id = $2 and source = 'logs' and disconnected_at is null",
      [clientId, input.siteId],
    );
    let connectionId = live.find((c) => c.external_id === externalId)?.connection_id;
    // One archive per site: another account replaces the old one, whose history stays.
    for (const other of live.filter((c) => c.connection_id !== connectionId)) {
      await tx.query("update core.connections set disconnected_at = now(), updated_at = now() where client_id = $1 and connection_id = $2", [clientId, other.connection_id]);
      await deleteSecret(tx, { clientId: clientId!, connectionId: other.connection_id });
    }
    if (connectionId) {
      // The same account: its new password and settings (the fix for a refused sign-in).
      await tx.query(
        "update core.connections set status = $3, status_note = $4, checked_at = now(), updated_at = now() where client_id = $1 and connection_id = $2",
        [clientId, connectionId, status, note],
      );
      await tx.query("update core.archive_connections set ftp_tls = $3, directory = $4 where client_id = $1 and connection_id = $2", [
        clientId,
        connectionId,
        s.tls,
        found.directory,
      ]);
    } else {
      const { rows } = await tx.query<{ connection_id: string }>(
        `insert into core.connections
           (client_id, site_id, source, status, status_note, credential_kind, external_id, external_name, connected_by, checked_at)
         values ($1, $2, 'logs', $3, $4, 'ftp_password', $5, $6, $7, now())
         returning connection_id`,
        [clientId, input.siteId, status, note, externalId, s.host, input.userId],
      );
      connectionId = rows[0]!.connection_id;
      await tx.query(
        `insert into core.archive_connections (client_id, connection_id, ftp_host, ftp_port, ftp_tls, ftp_user, directory)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [clientId, connectionId, s.host, s.port, s.tls, s.user, found.directory],
      );
    }
    await storeSecret(tx, { clientId: clientId!, connectionId, provider: "ftp" }, { password: s.password });
    await enqueue(tx, "archive.pull", { clientId: clientId!, connectionId }, { singletonKey: connectionId });
    return { connection: toArchiveConnection(await readRow(tx, clientId!, connectionId)), files: found.files, otherArchives: found.otherArchives };
  });
}

/** POST /internal/connections/bd-archive/check: signs in again now and queues a pull. */
export async function checkArchiveConnection(input: { userId: string; connectionId: string }) {
  const loaded = await withTenant(input.userId, { all: true }, async (tx, { access }) => {
    const { rows } = await tx.query<{ client_id: string; site_id: string }>(
      `select client_id, site_id from core.connections
        where client_id = any($1) and connection_id = $2 and source = 'logs' and disconnected_at is null`,
      [[...access.clients.keys()], input.connectionId],
    );
    return rows[0];
  });
  if (!loaded) throw new RequestError(404, "not_found", "No such connection, or you don't have access to it.");
  const prepared = await withTenant(input.userId, { siteId: loaded.site_id, roles: MANAGE }, async (tx) => {
    const archive = (await readArchiveSettings(tx, loaded.client_id, input.connectionId))!;
    const secret = await readSecret<ArchiveSecret>(tx, { clientId: loaded.client_id, connectionId: input.connectionId, provider: "ftp" });
    if (!secret) throw new RequestError(409, "no_credentials", "This connection has no stored password; add it again.");
    return { archive, password: secret.reveal().password, hosts: await siteHosts(tx, loaded.client_id, loaded.site_id) };
  });
  const a = prepared.archive;
  let status = "healthy";
  let note: string | null = null;
  try {
    const found = await probe({ host: a.host, port: a.port, tls: a.tls, user: a.user, password: prepared.password, directory: a.directory }, prepared.hosts);
    if (!found.files.length) note = `No -ssl_log- archives for ${prepared.hosts[0]} in "${a.directory}" yet.`;
  } catch (err) {
    if (!(err instanceof RequestError) || err.status === 502) throw err;
    status = err.code === "ftp_rejected" ? "reauth_required" : "provider_error";
    note = err.message;
  }
  return withTenant(input.userId, { siteId: loaded.site_id, roles: MANAGE }, async (tx) => {
    await tx.query(
      "update core.connections set status = $3, status_note = $4, checked_at = now(), updated_at = now() where client_id = $1 and connection_id = $2",
      [loaded.client_id, input.connectionId, status, note],
    );
    if (status === "healthy") await enqueue(tx, "archive.pull", { clientId: loaded.client_id, connectionId: input.connectionId }, { singletonKey: input.connectionId });
    return { connection: toArchiveConnection(await readRow(tx, loaded.client_id, input.connectionId)) };
  });
}

/** POST /internal/connections/bd-archive/get { userId, siteId }: the site's live archive connection, or null. */
export async function getArchiveConnection(input: { userId: string; siteId: string }) {
  return withTenant(input.userId, { siteId: input.siteId, roles: READ }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ connection_id: string }>(
      `select connection_id from core.connections
        where client_id = $1 and site_id = $2 and source = 'logs' and credential_kind = 'ftp_password' and disconnected_at is null
        order by created_at desc limit 1`,
      [clientId, input.siteId],
    );
    return { connection: rows[0] ? toArchiveConnection(await readRow(tx, clientId!, rows[0].connection_id)) : null };
  });
}

/** POST /internal/connections/bd-archive/disconnect { userId, siteId, connectionId }: no more pulls; the history stays, the password goes. */
export async function disconnectArchiveConnection(input: { userId: string; siteId: string; connectionId: string }) {
  return withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ connection_id: string }>(
      `update core.connections set disconnected_at = now(), updated_at = now()
        where client_id = $1 and site_id = $2 and connection_id = $3 and source = 'logs' and credential_kind = 'ftp_password' and disconnected_at is null
        returning connection_id`,
      [clientId, input.siteId, input.connectionId],
    );
    if (!rows[0]) throw new RequestError(404, "not_found", "No such archive connection on this site.");
    await deleteSecret(tx, { clientId: clientId!, connectionId: input.connectionId });
    return { disconnected: true };
  });
}
