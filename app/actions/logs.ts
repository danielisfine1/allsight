"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { checkArchive, connectArchive, disconnectArchive } from "@/lib/data/archive";
import type { ArchiveConnectResult } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { attempt, fieldErrors, siteAccess, type ActionResult, type SiteRef } from "./access";

// The site's cPanel archive (D20, D23): connect an FTP account that reads
// logs/, check it again now, disconnect it. The password goes to the server,
// which signs in before answering and keeps it encrypted; the browser never
// gets it back. Owners and admins only (the server says so for other roles).

const archiveSchema = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Enter the FTP server's name, such as ftp.example.com or the server cPanel names.")
    .regex(/^[a-z0-9.-]+$/, "Only the server's name: no ftp://, no path, no port (that has its own field)."),
  port: z.coerce.number().int("A whole number, usually 21.").min(1, "1–65535, usually 21.").max(65535, "1–65535, usually 21."),
  tls: z.enum(["explicit", "implicit", "none"]),
  user: z.string().trim().min(1, "Enter the FTP account's user name, such as allsight@example.com.").max(200, "Keep it under 200 characters."),
  password: z.string().min(1, "Enter the FTP account's password.").max(500, "Keep it under 500 characters."),
  directory: z
    .string()
    .trim()
    .max(500, "Keep it under 500 characters.")
    .refine((d) => !d.includes(".."), "A folder inside the account, without ..")
    .optional(),
});

export type ArchiveForm = { host: string; port: string; tls: "explicit" | "implicit" | "none"; user: string; password: string; directory: string };

/** The server's own words for what went wrong (the FTP server refused, a certificate didn't match, no archives), else rethrown. */
async function told<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status !== 401 && (error.status < 500 || error.code === "ftp_unavailable")) return { ok: false, error: error.message };
    if (error instanceof ServerError && error.code === "timeout") return { ok: false, error: "The FTP server took too long to answer. Check the host and port, then try again." };
    throw error;
  }
}

export async function connectLogArchive(ref: SiteRef, form: ArchiveForm): Promise<ActionResult<{ result: ArchiveConnectResult }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const parsed = archiveSchema.safeParse({ ...form, directory: form.directory.trim() || undefined });
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    return told(async () => {
      const result = await connectArchive(userId, site.id, parsed.data);
      refresh();
      return { ok: true as const, result };
    });
  });
}

export async function checkLogArchive(ref: SiteRef, connectionId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await siteAccess(ref);
    return told(async () => {
      await checkArchive(userId, connectionId);
      refresh();
      return { ok: true as const };
    });
  });
}

export async function disconnectLogArchive(ref: SiteRef, connectionId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return told(async () => {
      await disconnectArchive(userId, site.id, connectionId);
      refresh();
      return { ok: true as const };
    });
  });
}
