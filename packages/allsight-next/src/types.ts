// The shapes the library works with. RequestLike and EventLike are the parts
// of Next's NextRequest and NextFetchEvent it uses (Next 14 to 16), so the
// package needs nothing from `next` at run time. IngestEvent and IngestBatch
// are the ingest event v1 contract (docs/design/ingest-event-v1.md).

export type RequestLike = {
  url: string;
  method: string;
  headers: { get(name: string): string | null };
  /** Next 14 only (removed in 15): the client IP when the platform knows it. */
  ip?: string;
};

export type EventLike = { waitUntil(promise: Promise<unknown>): void };

export type EventKind = "crawler" | "ai_referral" | "test";

/** Which rule matched: ua:GPTBot, ref:chatgpt.com or utm:chatgpt.com. */
export type Match = { kind: "crawler" | "ai_referral"; rule: string };

export type IngestEvent = {
  id: string;
  ts: string;
  kind: EventKind;
  method: string;
  scheme: "https" | "http";
  host: string;
  path: string;
  query?: string;
  ip?: string;
  ua: string;
  referer?: string;
  headers?: Record<string, string>;
  match?: string;
};

export type IngestBatch = {
  v: 1;
  collector: { name: "allsight-next"; version: string; platform: string };
  events: IngestEvent[];
};
