// Log collection: /internal/ingest/keys/create, /internal/ingest/keys/list,
// /internal/ingest/keys/revoke, /internal/ingest/status, /internal/ingest/verify,
// /internal/connections/bd-archive/create, /internal/connections/bd-archive/check.
// The logic is in ingest/ and archive/.

import { checkArchiveConnection, createArchiveConnection, disconnectArchiveConnection, getArchiveConnection } from "../archive/connection.ts";
import { invalid, optionalText, uuid, type Body } from "../http.ts";
import { createKey, listKeys, revokeKey } from "../ingest/keys.ts";
import { ingestStatus, verifyInstallation } from "../ingest/status.ts";

export const createIngestKey = (body: Body) =>
  createKey({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), label: optionalText(body, "label", 100) });

export const listIngestKeys = (body: Body) => listKeys({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId") });

export const revokeIngestKey = (body: Body) => revokeKey({ userId: uuid(body, "userId"), keyId: uuid(body, "keyId") });

export const status = (body: Body) => ingestStatus({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId") });

function waitMs(body: Body): number | undefined {
  const value = body.waitMs;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 15_000) throw invalid("waitMs is 0–15000.");
  return value;
}

export function verify(body: Body) {
  const collector = body.collector ?? undefined;
  if (collector !== undefined && collector !== "bd-widget" && collector !== "allsight-next") throw invalid('collector is "bd-widget" or "allsight-next".');
  return verifyInstallation({
    userId: uuid(body, "userId"),
    siteId: uuid(body, "siteId"),
    keyId: body.keyId === undefined || body.keyId === null ? undefined : uuid(body, "keyId"),
    collector,
    widget: optionalText(body, "widget", 100),
    waitMs: waitMs(body),
  });
}

export const createArchive = (body: Body) =>
  createArchiveConnection({
    userId: uuid(body, "userId"),
    siteId: uuid(body, "siteId"),
    host: body.host,
    port: body.port ?? undefined,
    tls: body.tls ?? undefined,
    user: body.user,
    password: body.password,
    directory: body.directory ?? undefined,
  });

export const checkArchive = (body: Body) => checkArchiveConnection({ userId: uuid(body, "userId"), connectionId: uuid(body, "connectionId") });

export const getArchive = (body: Body) => getArchiveConnection({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId") });

export const disconnectArchive = (body: Body) =>
  disconnectArchiveConnection({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), connectionId: uuid(body, "connectionId") });
