import "server-only";
import { callServer } from "@/lib/server";
import { isDemoSite } from "./demo";
import type { ArchiveConnection, ArchiveConnectResult } from "./types";

// The BD cPanel archive (D20, D23): an FTP account that reads the site's
// logs/, its password kept encrypted on the server and never sent back. The
// setup form reads the connection's settings, connects (signing in and
// finding the archives before it answers; the same account again takes a new
// password, another account replaces it), checks it again now, and
// disconnects it. Demo sites have none.
//
//   getArchiveConnection     POST /internal/connections/bd-archive/get         { siteId } → { connection | null }
//   connectArchive           POST /internal/connections/bd-archive/create      { siteId, host, port?, tls?, user, password, directory? }
//   checkArchive             POST /internal/connections/bd-archive/check       { connectionId } → { connection }
//   disconnectArchive        POST /internal/connections/bd-archive/disconnect  { siteId, connectionId }

export type ArchiveInput = { host: string; port?: number; tls: ArchiveConnection["ftp"]["tls"]; user: string; password: string; directory?: string };

export async function getArchiveConnection(userId: string, siteId: string): Promise<ArchiveConnection | null> {
  if (isDemoSite(siteId)) return null;
  return (await callServer<{ connection: ArchiveConnection | null }>("/internal/connections/bd-archive/get", { userId, siteId })).connection;
}

export async function connectArchive(userId: string, siteId: string, input: ArchiveInput): Promise<ArchiveConnectResult> {
  // Signing in to the FTP server and listing the directory: longer than a read.
  return callServer<ArchiveConnectResult>("/internal/connections/bd-archive/create", { userId, siteId, ...input }, { timeoutMs: 45_000 });
}

export async function checkArchive(userId: string, connectionId: string): Promise<ArchiveConnection> {
  return (await callServer<{ connection: ArchiveConnection }>("/internal/connections/bd-archive/check", { userId, connectionId }, { timeoutMs: 45_000 })).connection;
}

export async function disconnectArchive(userId: string, siteId: string, connectionId: string): Promise<void> {
  await callServer("/internal/connections/bd-archive/disconnect", { userId, siteId, connectionId });
}
