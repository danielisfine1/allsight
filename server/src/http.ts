// Request plumbing shared by the endpoints: errors, JSON in and out, the
// internal token, and checks on input fields.

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { internalToken } from "./config.ts";

/** An error the client sees as { error: { code, message } } with this status. */
export class RequestError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type Body = Record<string, unknown>;

/** An /internal endpoint: its path and its handler (app.ts routes them). */
export type Route = [path: string, handler: (body: Body) => Promise<unknown>];

export function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

export function error(res: ServerResponse, status: number, code: string, message: string) {
  json(res, status, { error: { code, message } });
}

export function checkToken(req: IncomingMessage) {
  const expected = internalToken();
  if (!expected) throw new RequestError(503, "unavailable", "SERVER_INTERNAL_TOKEN is empty in .env.");
  const given = Buffer.from(String(req.headers["x-internal-token"] ?? ""));
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new RequestError(401, "unauthorized", "Bad or missing x-internal-token.");
  }
}

export async function readJson(req: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new RequestError(413, "too_large", "The body is over 1 MB.");
    chunks.push(chunk as Buffer);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Body;
  } catch {
    // falls through to the error below
  }
  throw new RequestError(400, "invalid_input", "The body must be a JSON object.");
}

// Input checks. Each returns the value or throws a 400 naming the field.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function invalid(message: string): RequestError {
  return new RequestError(400, "invalid_input", message);
}

export function uuid(body: Body, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !UUID.test(value)) throw invalid(`${field} must be a uuid.`);
  return value.toLowerCase();
}

/** A list of uuids, or undefined when absent. */
export function optionalUuidList(body: Body, field: string, max = 200): string[] | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== "string" || !UUID.test(v))) {
    throw invalid(`${field} must be a list of at most ${max} uuids.`);
  }
  return (value as string[]).map((v) => v.toLowerCase());
}

export function text(body: Body, field: string, max = 200): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) throw invalid(`${field} is required.`);
  if (value.trim().length > max) throw invalid(`${field} is longer than ${max} characters.`);
  return value.trim();
}

export function optionalText(body: Body, field: string, max = 200): string | undefined {
  return body[field] === undefined || body[field] === null ? undefined : text(body, field, max);
}

export function optionalBoolean(body: Body, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalid(`${field} must be true or false.`);
  return value;
}

/** A positive whole number up to max, or the fallback when absent. */
export function optionalLimit(body: Body, field: string, fallback: number, max: number): number {
  const value = body[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw invalid(`${field} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/** An IANA time zone name, such as Europe/Madrid. */
export function timezone(body: Body, field: string): string {
  const value = text(body, field, 100);
  // Names only: Intl also takes offsets like "+01:00", which Postgres reads
  // with the opposite sign (POSIX).
  if (!/^[A-Za-z]/.test(value)) throw invalid(`${field} must be an IANA time zone, such as Europe/Madrid.`);
  try {
    // Throws a RangeError for names Intl doesn't know.
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    throw invalid(`${field} must be an IANA time zone, such as Europe/Madrid.`);
  }
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

/** Lower-case letters, digits and inner hyphens, up to 50 characters. */
export function slug(body: Body, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !SLUG.test(value)) {
    throw invalid(`${field} must be 1–50 lower-case letters, digits or hyphens, starting and ending with a letter or digit.`);
  }
  return value;
}

/** The Postgres error code of a failed query (23505 unique violation, …), if it has one. */
export function pgCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

export function pgConstraint(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "constraint" in err && typeof err.constraint === "string"
    ? err.constraint
    : undefined;
}
