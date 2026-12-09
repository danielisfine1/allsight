// Ingest event v1 (docs/design/ingest-event-v1.md), checked field
// by field: a body that breaks the contract is refused whole with a 400 that
// names the first bad field, so a collector bug shows up on its first send.
// Unknown fields are ignored. Headers outside the allowlist are dropped, never
// stored (cookies and authorization included). Changing any rule here means
// v2, never an edit to v1.

import { isIP } from "node:net";

export const MAX_EVENTS = 50;

/** The only request headers a collector may forward (contract §Event `headers`). */
export const HEADER_ALLOWLIST = [
  "accept",
  "accept-language",
  "from",
  "signature-agent",
  "signature",
  "signature-input",
  "x-forwarded-for",
  "cf-connecting-ip",
  "cf-ipcountry",
  "x-real-ip",
] as const;

export type EventKind = "crawler" | "ai_referral" | "test";

export type IngestEvent = {
  id: string;
  ts: string;
  kind: EventKind;
  method: string;
  scheme: "https" | "http";
  host: string;
  path: string;
  query: string | null;
  status: number | null;
  duration_ms: number | null;
  bytes: number | null;
  ip: string | null;
  ua: string;
  referer: string | null;
  headers: Record<string, string> | null;
  cache: "hit" | "miss" | "bypass" | null;
  match: string | null;
};

export type Collector = { name: string; version: string; platform: string | null };

export type Batch = { v: 1; collector: Collector; events: IngestEvent[] };

export class ContractError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const HOST = /^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/;
const METHOD = /^[A-Z]{1,16}$/;

type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const absent = (v: unknown) => v === undefined || v === null;

function fail(where: string, message: string): never {
  throw new ContractError(`${where} ${message}`);
}

function str(o: Obj, field: string, where: string, max: number): string {
  const v = o[field];
  if (typeof v !== "string" || !v) fail(`${where}.${field}`, "is required (a string).");
  if (v.length > max) fail(`${where}.${field}`, `is longer than ${max} characters.`);
  return v;
}

function optStr(o: Obj, field: string, where: string, max: number): string | null {
  if (absent(o[field]) || o[field] === "") return null;
  return str(o, field, where, max);
}

function optInt(o: Obj, field: string, where: string, min: number, max: number): number | null {
  const v = o[field];
  if (absent(v)) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) fail(`${where}.${field}`, `must be a whole number from ${min} to ${max}.`);
  return v;
}

function oneOf<T extends string>(o: Obj, field: string, where: string, values: readonly T[], required: boolean): T | null {
  const v = o[field];
  if (absent(v) && !required) return null;
  if (typeof v !== "string" || !values.includes(v as T)) fail(`${where}.${field}`, `must be one of ${values.join(", ")}.`);
  return v as T;
}

function parseEvent(raw: unknown, where: string): IngestEvent {
  if (!isObject(raw)) fail(where, "must be an object.");
  const id = str(raw, "id", where, 36);
  if (!UUID.test(id) && !ULID.test(id)) fail(`${where}.id`, "must be a UUID or a 26-character ULID.");
  const ts = str(raw, "ts", where, 40);
  if (!RFC3339_UTC.test(ts) || Number.isNaN(Date.parse(ts))) fail(`${where}.ts`, "must be an RFC 3339 time in UTC, such as 2026-10-19T08:00:00.123Z.");
  const kind = oneOf(raw, "kind", where, ["crawler", "ai_referral", "test"] as const, true)!;
  const method = str(raw, "method", where, 16).toUpperCase();
  if (!METHOD.test(method)) fail(`${where}.method`, "must be an HTTP method, such as GET.");
  const scheme = oneOf(raw, "scheme", where, ["https", "http"] as const, true)!;
  const host = str(raw, "host", where, 253);
  if (!HOST.test(host)) fail(`${where}.host`, "must be the Host header, in lower case.");
  const path = str(raw, "path", where, 4096);
  if (!path.startsWith("/")) fail(`${where}.path`, 'must start with "/".');
  const query = optStr(raw, "query", where, 4096)?.replace(/^\?/, "") || null;
  const ip = optStr(raw, "ip", where, 64);
  if (ip !== null && !isIP(ip)) fail(`${where}.ip`, "must be an IPv4 or IPv6 address.");
  if (kind === "crawler" && ip === null) fail(`${where}.ip`, "is required for a crawler event.");
  const ua = str(raw, "ua", where, 1024);

  let headers: Record<string, string> | null = null;
  if (!absent(raw.headers)) {
    if (!isObject(raw.headers)) fail(`${where}.headers`, "must be an object of strings.");
    for (const [name, value] of Object.entries(raw.headers)) {
      const lower = name.toLowerCase();
      if (!(HEADER_ALLOWLIST as readonly string[]).includes(lower)) continue;
      if (typeof value !== "string" || value.length > 2048) fail(`${where}.headers.${lower}`, "must be a string of at most 2,048 characters.");
      (headers ??= {})[lower] = value;
    }
  }

  return {
    id: UUID.test(id) ? id.toLowerCase() : id.toUpperCase(),
    ts: new Date(ts).toISOString(),
    kind,
    method,
    scheme,
    host,
    path,
    query,
    status: optInt(raw, "status", where, 100, 599),
    duration_ms: optInt(raw, "duration_ms", where, 0, 3_600_000),
    bytes: optInt(raw, "bytes", where, 0, Number.MAX_SAFE_INTEGER),
    ip,
    ua,
    referer: optStr(raw, "referer", where, 2048),
    headers,
    cache: oneOf(raw, "cache", where, ["hit", "miss", "bypass"] as const, false),
    match: optStr(raw, "match", where, 200),
  };
}

/** The body as a v1 batch, or a ContractError naming the first field that breaks the contract. */
export function parseBatch(body: unknown): Batch {
  if (!isObject(body)) fail("body", "must be a JSON object.");
  if (body.v !== 1) fail("v", "must be 1.");
  const c = body.collector;
  if (!isObject(c)) fail("collector", "is required: { name, version, platform }.");
  const name = str(c, "name", "collector", 100);
  if (!NAME.test(name)) fail("collector.name", "must be lower-case letters, digits, dots, dashes or underscores, such as bd-widget.");
  const version = str(c, "version", "collector", 50);
  if (!SEMVER.test(version)) fail("collector.version", "must be a semver version, such as 1.0.0.");
  const platform = optStr(c, "platform", "collector", 200);
  const events = body.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS) fail("events", `must be a list of 1 to ${MAX_EVENTS} events.`);
  return { v: 1, collector: { name, version, platform }, events: events.map((e, i) => parseEvent(e, `events[${i}]`)) };
}
