// archive.pull: a site's cPanel access-log archives (D20, D23), daily and
// when the connection is made. Over FTP(S), outside any transaction:
//
//   1. list the archive directory; the files wanted are this month's and
//      last month's <host>-ssl_log-<Mon>-<Year>.gz for each of the site's
//      hosts (and their bare / www. forms: cPanel names logs by domain)
//   2. skip a file whose size and modification time haven't changed
//   3. stream it: SHA-256 of the bytes as downloaded, gunzip, every line
//      parsed and filtered (parse.ts): AI crawler lines kept as received,
//      AI-referral lines redacted, human lines counted and dropped
//   4. the kept lines go to object storage, the file's record to
//      raw.archive_pulls (the same file again is one record)
//   5. in one transaction: the file's earlier facts replaced by this pull's
//      (log_requests@1, derive.ts), its span recorded in ops.archive_files,
//      and every local day of that span marked dirty (source logs)
//
// The span: from the start of the file's month (in the log's own UTC offset)
// to its last line, or to the month's end once next month's file exists. For
// those days the archive is the complete record and the rollup reads it
// instead of the collector (rollups/logs.ts).
//
// archive.sync (daily) enqueues a pull for every live archive connection.
// A rejected password stops the connection (reauth_required); anything else
// the server says is recorded and the job retried by pg-boss.

import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { blobs } from "../blobs.ts";
import { db } from "../db.ts";
import { enqueue, type JobData } from "../jobs/boss.ts";
import { claimsOf, writeFacts, type LogRecord } from "../ingest/derive.ts";
import { verifyMany } from "../ingest/verification.ts";
import { log } from "../log.ts";
import { siteRules, type SiteRules } from "../pages.ts";
import { ensurePartitions } from "../partitions.ts";
import { ftpConnect } from "../providers.ts";
import { localDays } from "../rollups/crawl.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { readSecret } from "../vault.ts";
import { FtpError, type FtpClient, type FtpEntry, type FtpTls } from "./ftp.ts";
import { ARCHIVE_PARSER_VERSION, archiveFileName, archiveName, keepLine, monthStartAt, parseLine, type Kept } from "./parse.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

/** A monthly archive bigger than this (gzipped) is refused rather than streamed. */
export const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;

export type ArchiveSecret = { password: string };

export type ArchiveSettings = {
  connectionId: string;
  siteId: string;
  status: string;
  host: string;
  port: number;
  tls: FtpTls;
  user: string;
  directory: string;
};

type Known = { bytes: number | null; modifiedAt: Date | null; status: string; coversFrom: Date | null; coversTo: Date | null };

type Prepared = ArchiveSettings & { site: SiteRules; timezone: string; password: string; known: Map<string, Known> };

export async function readArchiveSettings(tx: Tx, clientId: string, connectionId: string): Promise<ArchiveSettings | undefined> {
  const { rows } = await tx.query<{
    site_id: string;
    status: string;
    ftp_host: string;
    ftp_port: number;
    ftp_tls: FtpTls;
    ftp_user: string;
    directory: string;
  }>(
    `select c.site_id, c.status, a.ftp_host, a.ftp_port, a.ftp_tls, a.ftp_user, a.directory
       from core.connections c join core.archive_connections a on a.client_id = c.client_id and a.connection_id = c.connection_id
      where c.client_id = $1 and c.connection_id = $2 and c.source = 'logs' and c.disconnected_at is null`,
    [clientId, connectionId],
  );
  const r = rows[0];
  return r && { connectionId, siteId: r.site_id, status: r.status, host: r.ftp_host, port: r.ftp_port, tls: r.ftp_tls, user: r.ftp_user, directory: r.directory };
}

/** The archive file names a site's hosts can have: each host, and its bare or www. form. */
export function archiveHosts(siteHosts: string[]): string[] {
  return [...new Set(siteHosts.flatMap((h) => [h, h.startsWith("www.") ? h.slice(4) : `www.${h}`]))];
}

/** This month's and last month's archive names for the hosts (UTC months). */
export function wantedFiles(hosts: string[], now: Date): Array<{ name: string; host: string; year: number; month: number }> {
  const months = [-1, 0].map((delta) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + delta, 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
  });
  return hosts.flatMap((host) => months.map((m) => ({ name: archiveFileName(host, m.year, m.month), host, ...m })));
}

const joinPath = (directory: string, name: string) => (directory === "." || directory === "" ? name : `${directory.replace(/\/+$/, "")}/${name}`);

export type FetchedFile = {
  sha256: Buffer;
  bytes: number;
  linesTotal: number;
  rejected: number;
  kept: Kept[];
  firstAt: Date | null;
  lastAt: Date | null;
  offset: string | null;
};

/** Streams one archive: hashes the bytes, parses and filters every line. Human lines go no further than this function. */
export async function fetchArchive(client: FtpClient, path: string): Promise<FetchedFile> {
  const { stream, done } = await client.download(path);
  const hash = createHash("sha256");
  let bytes = 0;
  stream.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    hash.update(chunk);
    if (bytes > MAX_ARCHIVE_BYTES) stream.destroy(new Error(`${path} is over ${MAX_ARCHIVE_BYTES} bytes.`));
  });
  const gunzip = createGunzip();
  stream.on("error", (err) => gunzip.destroy(err));
  const lines = createInterface({ input: stream.pipe(gunzip), crlfDelay: Infinity });
  const out: FetchedFile = { sha256: Buffer.alloc(0), bytes: 0, linesTotal: 0, rejected: 0, kept: [], firstAt: null, lastAt: null, offset: null };
  for await (const line of lines) {
    if (!line) continue;
    out.linesTotal++;
    const kept = keepLine(line);
    if (kept === "unparsed") {
      out.rejected++;
      continue;
    }
    // Every parsed line, human or not, dates the file's span.
    const at = kept ? kept.parsed.ts : parseLine(line)!.ts;
    out.offset ??= kept ? kept.parsed.offset : parseLine(line)!.offset;
    if (!out.firstAt || at < out.firstAt) out.firstAt = at;
    if (!out.lastAt || at > out.lastAt) out.lastAt = at;
    if (kept) out.kept.push(kept);
  }
  await done;
  out.sha256 = hash.digest();
  out.bytes = bytes;
  return out;
}

/** The stored kept lines as deriver input. A line's key: its SHA-256 (16 bytes, hex) and its occurrence in the file. */
export function recordsOf(text: string, host: string, pullId: string | null): LogRecord[] {
  const seen = new Map<string, number>();
  const records: LogRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const kept = keepLine(line);
    if (!kept || kept === "unparsed") continue;
    const hash = createHash("sha256").update(line).digest().subarray(0, 16).toString("hex");
    const n = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, n);
    const p = kept.parsed;
    records.push({
      origin: "archive",
      requestKey: `${hash}:${n}`,
      ts: p.ts,
      kind: kept.kind,
      method: p.method,
      scheme: "https",
      host,
      path: p.path,
      query: p.query,
      status: p.status,
      bytes: p.bytes,
      durationMs: null,
      cache: null,
      ip: kept.kind === "crawler" ? p.ip : null,
      ua: p.ua,
      referer: p.referer,
      signed: false,
      collector: null,
      keyId: null,
      pullId,
    });
  }
  return records;
}

/** Stores one fetched file and replaces its facts. */
async function storeFile(
  p: Prepared,
  clientId: string,
  file: { name: string; host: string; year: number; month: number; modifiedAt: Date | null },
  fetched: FetchedFile,
  nextMonthExists: boolean,
): Promise<void> {
  const text = fetched.kept.map((k) => `${k.line}\n`).join("");
  const blob = await blobs().put(clientId, "archive-lines", text, "log");
  // Derived from what was stored, never from the download itself.
  const records = recordsOf(text, file.host, null);
  const verdicts = await verifyMany(claimsOf(records));
  const offset = fetched.offset ?? "+0000";
  const coversFrom = monthStartAt(file.year, file.month, offset);
  const coversTo = nextMonthExists ? monthStartAt(file.year, file.month + 1, offset) : (fetched.lastAt ?? coversFrom);
  await ensurePartitions([...records.map((r) => r.ts), coversFrom, coversTo]);

  await inTenant(scopeOf(clientId), async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`archive:${p.connectionId}:${file.name}`]);
    const inserted = await tx.query<{ pull_id: string }>(
      `insert into raw.archive_pulls
         (client_id, connection_id, file_name, file_bytes, file_sha256, file_modified_at, lines_total, lines_kept, lines_rejected,
          first_line_at, last_line_at, body_key, body_sha256, body_bytes, parser_version, received_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
       on conflict (client_id, connection_id, file_name, file_sha256) do nothing
       returning pull_id`,
      [clientId, p.connectionId, file.name, fetched.bytes, fetched.sha256, file.modifiedAt, fetched.linesTotal, fetched.kept.length,
        fetched.rejected, fetched.firstAt, fetched.lastAt, blob.key, blob.sha256, blob.bytes, ARCHIVE_PARSER_VERSION],
    );
    const pullId =
      inserted.rows[0]?.pull_id ??
      (
        await tx.query<{ pull_id: string }>(
          "select pull_id from raw.archive_pulls where client_id = $1 and connection_id = $2 and file_name = $3 and file_sha256 = $4",
          [clientId, p.connectionId, file.name, fetched.sha256],
        )
      ).rows[0]!.pull_id;

    const { rows: replaced } = await tx.query<{ ts: Date }>(
      `delete from facts.log_requests f
        where f.client_id = $1 and f.site_id = $2 and f.origin = 'archive'
          and f.pull_id in (select pull_id from raw.archive_pulls where client_id = $1 and connection_id = $3 and file_name = $4)
        returning f.ts`,
      [clientId, p.siteId, p.connectionId, file.name],
    );
    await writeFacts(tx, p.site, records.map((r) => ({ ...r, pullId })), verdicts);

    await tx.query(
      `insert into ops.archive_files
         (client_id, connection_id, file_name, host, month, status, covers_from, covers_to, file_bytes, file_modified_at, last_pull_id, pulled_at, error)
       values ($1, $2, $3, $4, $5, 'done', $6, $7, $8, $9, $10, now(), null)
       on conflict (client_id, connection_id, file_name) do update
         set status = 'done', covers_from = excluded.covers_from, covers_to = excluded.covers_to, file_bytes = excluded.file_bytes,
             file_modified_at = excluded.file_modified_at, last_pull_id = excluded.last_pull_id, pulled_at = now(), error = null`,
      [clientId, p.connectionId, file.name, file.host, `${file.year}-${String(file.month + 1).padStart(2, "0")}-01`, coversFrom, coversTo,
        fetched.bytes, file.modifiedAt, pullId],
    );
    const days = new Set(await localDays(tx, coversFrom, new Date(coversTo.getTime() + 1), p.timezone));
    for (const r of replaced) for (const d of await localDays(tx, r.ts, new Date(r.ts.getTime() + 1), p.timezone)) days.add(d);
    await markDirty(tx, { clientId, siteId: p.siteId, source: "logs" }, [...days]);
  });
  log.info(`archive ${file.name}: ${fetched.linesTotal} lines, ${fetched.kept.length} kept, ${fetched.rejected} unparsed`);
}

/**
 * An unchanged file whose month has ended (next month's file exists): its
 * span now reaches the month's end, without fetching it again.
 */
async function closeMonth(p: Prepared, clientId: string, file: { name: string; year: number; month: number }, known: Known): Promise<void> {
  if (!known.coversFrom || !known.coversTo) return;
  const end = new Date(known.coversFrom.getTime() + (Date.UTC(file.year, file.month + 1, 1) - Date.UTC(file.year, file.month, 1)));
  if (known.coversTo >= end) return;
  await inTenant(scopeOf(clientId), async (tx) => {
    await tx.query("update ops.archive_files set covers_to = $4 where client_id = $1 and connection_id = $2 and file_name = $3", [
      clientId,
      p.connectionId,
      file.name,
      end,
    ]);
    await markDirty(tx, { clientId, siteId: p.siteId, source: "logs" }, await localDays(tx, known.coversTo!, end, p.timezone));
  });
}

async function setStatus(clientId: string, connectionId: string, status: string, note: string | null, synced = false) {
  await inTenant(scopeOf(clientId), (tx) =>
    tx.query(
      `update core.connections set status = $3, status_note = $4, updated_at = now(), checked_at = now(),
              last_sync_at = case when $5 then now() else last_sync_at end
        where client_id = $1 and connection_id = $2`,
      [clientId, connectionId, status, note?.slice(0, 500) ?? null, synced],
    ),
  );
}

/** What a failed FTP step means for the connection; true when the job should be retried. */
export function ftpFailure(err: unknown): { status: string; note: string; retry: boolean } {
  if (!(err instanceof FtpError)) return { status: "provider_error", note: `The archive pull failed: ${err instanceof Error ? err.message : String(err)}`, retry: true };
  switch (err.kind) {
    case "auth":
      return { status: "reauth_required", note: "The FTP server refused the user name or password. Add the connection again with the new password.", retry: false };
    case "tls":
      return { status: "provider_error", note: `${err.message} Check the FTP host name matches its certificate (cPanel's FTP often uses the server's name).`, retry: false };
    case "not_found":
      return { status: "provider_error", note: `${err.message} Check the archive directory.`, retry: false };
    default:
      return { status: "provider_error", note: err.message, retry: true };
  }
}

/** archive.pull: this month's and last month's archives of one connection. */
export async function pullArchive(data: JobData["archive.pull"], now = new Date()): Promise<void> {
  const prepared = await inTenant(scopeOf(data.clientId), async (tx): Promise<Prepared | null> => {
    const settings = await readArchiveSettings(tx, data.clientId, data.connectionId);
    if (!settings || ["reauth_required", "paused_by_user"].includes(settings.status)) return null;
    const secret = await readSecret<ArchiveSecret>(tx, { clientId: data.clientId, connectionId: data.connectionId, provider: "ftp" });
    const site = await siteRules(tx, settings.siteId);
    if (!secret || !site) return null;
    const { rows: tz } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [
      data.clientId,
      settings.siteId,
    ]);
    const { rows: files } = await tx.query<{
      file_name: string;
      file_bytes: string | null;
      file_modified_at: Date | null;
      status: string;
      covers_from: Date | null;
      covers_to: Date | null;
    }>(
      "select file_name, file_bytes, file_modified_at, status, covers_from, covers_to from ops.archive_files where client_id = $1 and connection_id = $2",
      [data.clientId, data.connectionId],
    );
    const known = new Map<string, Known>(
      files.map((f) => [
        f.file_name,
        { bytes: f.file_bytes === null ? null : Number(f.file_bytes), modifiedAt: f.file_modified_at, status: f.status, coversFrom: f.covers_from, coversTo: f.covers_to },
      ]),
    );
    return { ...settings, site, timezone: tz[0]!.timezone, password: secret.reveal().password, known };
  });
  if (!prepared) return;

  let client: FtpClient | undefined;
  try {
    client = await ftpConnect()({ host: prepared.host, port: prepared.port, tls: prepared.tls, user: prepared.user, password: prepared.password, timeoutMs: 30_000 });
    const listing = await client.list(prepared.directory);
    const present = new Map<string, FtpEntry>(listing.filter((e) => e.type !== "dir").map((e) => [e.name, e]));
    let pulled = 0;
    for (const file of wantedFiles(archiveHosts(prepared.site.hosts.map((h) => h.host)), now)) {
      const entry = present.get(file.name);
      if (!entry) continue;
      const path = joinPath(prepared.directory, file.name);
      const size = entry.size ?? (await client.size(path));
      const modifiedAt = entry.modifiedAt ?? (await client.modifiedAt(path));
      const next = new Date(Date.UTC(file.year, file.month + 1, 1));
      const nextMonthExists = present.has(archiveFileName(file.host, next.getUTCFullYear(), next.getUTCMonth()));
      const known = prepared.known.get(file.name);
      const unchanged = known?.status === "done" && known.bytes === size && known.modifiedAt?.getTime() === modifiedAt?.getTime();
      if (unchanged) {
        if (nextMonthExists) await closeMonth(prepared, data.clientId, file, known!);
        continue;
      }
      const fetched = await fetchArchive(client, path);
      await storeFile(prepared, data.clientId, { ...file, modifiedAt }, fetched, nextMonthExists);
      pulled++;
    }
    const files = wantedFiles(archiveHosts(prepared.site.hosts.map((h) => h.host)), now).filter((f) => present.has(f.name));
    await setStatus(
      data.clientId,
      data.connectionId,
      "healthy",
      files.length ? null : `No -ssl_log- archives for ${prepared.site.primaryHost} in "${prepared.directory}" yet.`,
      true,
    );
    log.info(`archive.pull ${data.connectionId}: ${pulled} file(s) fetched, ${files.length - pulled} unchanged`);
  } catch (err) {
    const failure = ftpFailure(err);
    await setStatus(data.clientId, data.connectionId, failure.status, failure.note);
    log.warn(`archive.pull ${data.connectionId}: ${failure.note}`);
    if (failure.retry) throw err instanceof Error ? new Error(failure.note) : err;
  } finally {
    await client?.close().catch(() => undefined);
  }
}

/**
 * Re-derives one stored pull from object storage, replacing its facts: what
 * a deriver change runs, and what the tests compare the live pull with.
 */
export async function rederivePull(clientId: string, pullId: string): Promise<number> {
  const pull = await inTenant(scopeOf(clientId), async (tx) => {
    const { rows } = await tx.query<{ connection_id: string; file_name: string; body_key: string; site_id: string; timezone: string }>(
      `select p.connection_id, p.file_name, p.body_key, c.site_id, s.timezone
         from raw.archive_pulls p
         join core.connections c on c.client_id = p.client_id and c.connection_id = p.connection_id
         join core.sites s on s.client_id = c.client_id and s.site_id = c.site_id
        where p.client_id = $1 and p.pull_id = $2`,
      [clientId, pullId],
    );
    return rows[0];
  });
  if (!pull) return 0;
  const text = (await blobs().get(pull.body_key)).toString("utf8");
  const records = recordsOf(text, archiveName(pull.file_name)!.host, pullId);
  const verdicts = await verifyMany(claimsOf(records));
  return inTenant(scopeOf(clientId), async (tx) => {
    const site = (await siteRules(tx, pull.site_id))!;
    await tx.query("delete from facts.log_requests where client_id = $1 and site_id = $2 and pull_id = $3", [clientId, pull.site_id, pullId]);
    const derived = await writeFacts(tx, site, records, verdicts);
    const days = new Set<string>();
    for (const t of derived.times) for (const d of await localDays(tx, t, new Date(t.getTime() + 1), pull.timezone)) days.add(d);
    await markDirty(tx, { clientId, siteId: pull.site_id, source: "logs" }, [...days]);
    return derived.written;
  });
}

/** archive.sync: a pull for every live archive connection. */
export async function syncArchives(): Promise<number> {
  const { rows } = await db().query<{ client_id: string; connection_id: string }>("select client_id, connection_id from ops.live_connections('logs')");
  for (const row of rows) {
    await enqueue(null, "archive.pull", { clientId: row.client_id, connectionId: row.connection_id }, { singletonKey: row.connection_id });
  }
  return rows.length;
}
