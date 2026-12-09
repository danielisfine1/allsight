// Tag event v1 (docs/design/tag-event-v1.md): what AllSight's
// JavaScript tag sends to POST /v1/tag, checked field by field. A body that
// breaks the contract is refused whole with a 400 naming the first bad field
// (the tag never reads it; a developer testing by hand does). Unknown fields
// are ignored. Separate from ingest event v1 (collector/contract.ts): changing
// a rule here means tag v2, never an edit to v1.

import { ContractError } from "../collector/contract.ts";

export const MAX_TAG_EVENTS = 25;
export const MAX_TAG_BODY_BYTES = 16 * 1024;

export const TAG_ID = /^as_tag_[0-9A-Za-z]{16}$/;
export const EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
export const TEST_CODE = /^[0-9A-Za-z]{6,32}$/;

export type TagMode = "cookieless" | "consent";
export type TagConsent = "none" | "granted" | "pending" | "denied";
export type TagEventType = "pageview" | "event" | "test";

export type TagEvent = {
  id: string;
  type: TagEventType;
  /** Browser clock, ms since the epoch. */
  at: number;
  host: string;
  path: string;
  /** The referrer's origin, or null. */
  ref: string | null;
  utm: string | null;
  name: string | null;
  code: string | null;
};

export type TagBatch = {
  v: 1;
  tag: string;
  tv: string;
  sent: number;
  mode: TagMode;
  consent: TagConsent;
  wd: boolean;
  events: TagEvent[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const ORIGIN = /^https?:\/\/[^/\s?#]+$/i;
// Any time from 2020 to 2100, in ms: a browser clock may be wrong, not absurd.
const MIN_MS = 1_577_836_800_000;
const MAX_MS = 4_102_444_800_000;

type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const absent = (v: unknown) => v === undefined || v === null || v === "";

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
  return absent(o[field]) ? null : str(o, field, where, max);
}

function time(o: Obj, field: string, where: string): number {
  const v = o[field];
  if (typeof v !== "number" || !Number.isInteger(v) || v < MIN_MS || v > MAX_MS) fail(`${where}.${field}`, "must be a time in ms since the epoch.");
  return v;
}

function oneOf<T extends string>(o: Obj, field: string, where: string, values: readonly T[]): T {
  const v = o[field];
  if (typeof v !== "string" || !values.includes(v as T)) fail(`${where}.${field}`, `must be one of ${values.join(", ")}.`);
  return v as T;
}

function parseEvent(raw: unknown, where: string): TagEvent {
  if (!isObject(raw)) fail(where, "must be an object.");
  const id = str(raw, "id", where, 36);
  if (!UUID.test(id)) fail(`${where}.id`, "must be a UUID.");
  const type = oneOf(raw, "type", where, ["pageview", "event", "test"] as const);
  const host = str(raw, "host", where, 253).toLowerCase();
  if (!HOST.test(host)) fail(`${where}.host`, "must be location.hostname.");
  const path = str(raw, "path", where, 1024);
  if (!path.startsWith("/") || /[?#\s]/.test(path)) fail(`${where}.path`, 'must be location.pathname: starting with "/", no query or fragment.');
  const ref = optStr(raw, "ref", where, 300);
  if (ref !== null && !ORIGIN.test(ref)) fail(`${where}.ref`, "must be the referrer's origin, such as https://chatgpt.com.");
  const name = optStr(raw, "name", where, 40);
  if (type === "event" && (name === null || !EVENT_NAME.test(name))) fail(`${where}.name`, "is required for an event: letters, digits, _ . -, up to 40.");
  const code = optStr(raw, "code", where, 32);
  if (type === "test" && (code === null || !TEST_CODE.test(code))) fail(`${where}.code`, "is required for a test: 6–32 letters or digits.");
  return {
    id: id.toLowerCase(),
    type,
    at: time(raw, "at", where),
    host,
    path,
    ref: ref?.toLowerCase() ?? null,
    utm: optStr(raw, "utm", where, 100),
    name: type === "event" ? name : null,
    code: type === "test" ? code : null,
  };
}

/** The body as a tag v1 batch, or a ContractError naming the first field that breaks the contract. */
export function parseTagBatch(body: unknown): TagBatch {
  if (!isObject(body)) fail("body", "must be a JSON object.");
  if (body.v !== 1) fail("v", "must be 1.");
  const tag = str(body, "tag", "body", 23);
  if (!TAG_ID.test(tag)) fail("tag", "must be a tag id: as_tag_ and 16 letters or digits.");
  const tv = str(body, "tv", "body", 40);
  if (!SEMVER.test(tv)) fail("tv", "must be the tag's version, such as 1.0.0.");
  const mode = oneOf(body, "mode", "body", ["cookieless", "consent"] as const);
  const consent = oneOf(body, "consent", "body", ["none", "granted", "pending", "denied"] as const);
  if (body.wd !== undefined && typeof body.wd !== "boolean") fail("wd", "must be true or false.");
  const events = body.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_TAG_EVENTS) fail("events", `must be a list of 1 to ${MAX_TAG_EVENTS} events.`);
  return {
    v: 1,
    tag,
    tv,
    sent: time(body, "sent", "body"),
    mode,
    consent,
    wd: body.wd === true,
    events: events.map((e, i) => parseEvent(e, `events[${i}]`)),
  };
}
