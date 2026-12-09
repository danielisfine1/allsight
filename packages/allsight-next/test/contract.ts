// The ingest event v1 contract (docs/design/ingest-event-v1.md) as a
// checker: every problem with a batch body, or none. The ingest endpoint
// validates the same rules, so a batch this accepts is one AllSight takes.

const KINDS = new Set(["crawler", "ai_referral", "test"]);
const HEADERS = new Set([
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
]);
const FIELDS = new Set([
  "id", "ts", "kind", "method", "scheme", "host", "path", "query", "status",
  "duration_ms", "bytes", "ip", "ua", "referer", "headers", "cache", "match",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const RFC3339_MS_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const MAX_BODY_BYTES = 64 * 1024;

export function batchProblems(raw: string): string[] {
  const problems: string[] = [];
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) problems.push("body over 64 KB");
  let batch: Record<string, unknown>;
  try {
    batch = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return ["not JSON"];
  }
  if (batch.v !== 1) problems.push("v is not 1");
  const collector = batch.collector as Record<string, unknown> | undefined;
  if (!collector || typeof collector.name !== "string" || typeof collector.platform !== "string") problems.push("collector name / platform");
  if (typeof collector?.version !== "string" || !SEMVER.test(collector.version)) problems.push("collector version is not semver");
  const events = batch.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > 50) return [...problems, "events: 1 to 50"];
  events.forEach((event, i) => problems.push(...eventProblems(event as Record<string, unknown>).map((p) => `events[${i}]: ${p}`)));
  return problems;
}

export function eventProblems(event: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const field of Object.keys(event)) if (!FIELDS.has(field)) problems.push(`unknown field ${field}`);
  const id = event.id;
  if (typeof id !== "string" || !(UUID.test(id) || ULID.test(id))) problems.push("id is not a UUID v4 or ULID");
  if (typeof event.ts !== "string" || !RFC3339_MS_UTC.test(event.ts)) problems.push("ts is not RFC 3339 with ms in UTC");
  if (!KINDS.has(event.kind as string)) problems.push("kind");
  if (typeof event.method !== "string" || !event.method) problems.push("method");
  if (event.scheme !== "https" && event.scheme !== "http") problems.push("scheme");
  if (typeof event.host !== "string" || !event.host || event.host !== event.host.toLowerCase()) problems.push("host is not lower case");
  if (typeof event.path !== "string" || !event.path.startsWith("/")) problems.push("path");
  if (event.query !== undefined && (typeof event.query !== "string" || event.query.startsWith("?"))) problems.push("query");
  for (const field of ["status", "duration_ms", "bytes"]) {
    if (event[field] !== undefined && !Number.isInteger(event[field])) problems.push(`${field} is not an integer`);
  }
  if (event.kind === "crawler" && (typeof event.ip !== "string" || !event.ip)) problems.push("a crawler needs ip");
  if (event.ip !== undefined && typeof event.ip !== "string") problems.push("ip");
  if (typeof event.ua !== "string" || event.ua.length > 1024) problems.push("ua: a string of at most 1,024 chars");
  if (event.referer !== undefined && (typeof event.referer !== "string" || event.referer.length > 2048)) problems.push("referer: at most 2,048 chars");
  if (event.headers !== undefined) {
    const headers = event.headers as Record<string, unknown>;
    for (const [name, value] of Object.entries(headers)) {
      if (!HEADERS.has(name)) problems.push(`header ${name} is not on the allowlist`);
      if (typeof value !== "string") problems.push(`header ${name} is not a string`);
    }
  }
  if (event.cache !== undefined && !["hit", "miss", "bypass"].includes(event.cache as string)) problems.push("cache");
  if (event.match !== undefined && typeof event.match !== "string") problems.push("match");
  return problems;
}
