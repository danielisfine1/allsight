// Entitlements: what an organization's plan lets it do, and what it used.
//
// This is the seam between AllSight and billing. The code asks here before
// the things a plan limits (a new client, a new site, an active prompt, an
// AI run) and reports every AI run's cost here afterwards. The answer comes
// from one implementation per process:
//
//   - by default, UNLIMITED: every check passes and usage goes nowhere. This
//     is a self-hosted copy: no plans, no billing, only the client's own
//     monthly AI budget (answers/budget.ts), which applies either way.
//   - with ALLSIGHT_ENTITLEMENTS set to a module's absolute path, that
//     module's default export (an Entitlements). allsight.io's billing lives
//     in such a module, outside this repository.
//
// Rules for an implementation: it runs inside the caller's transaction (tx,
// tenant context already set), so it can read what the change is about; it
// must be quick: a billing service is read through a cache (at most one short
// call per organization, then refreshed in the background), and reports go
// out batched, never awaited here; a payment provider is never called from
// here; and a check must never change data, only answer.

import { RequestError } from "./http.ts";
import type { Tx } from "./tenant.ts";

/** What a plan limits. */
export type Limited =
  /** A new client in an organization (agency plans charge per client). */
  | "client"
  /** A new site under a client. */
  | "site"
  /** A prompt becoming active (added, or resumed from paused): one prompt slot. */
  | "prompt"
  /** One AI run about to call a provider. */
  | "run";

export type CheckInput = {
  clientId: string;
  /** For "site" (none yet: the new one isn't made), "prompt" and "run". */
  siteId?: string;
  /** How many are being added at once (prompts resumed together); 1 when absent. */
  count?: number;
};

export type Verdict =
  | { ok: true }
  | {
      ok: false;
      /** Stable, for the UI: e.g. "plan_sites", "plan_prompts", "trial_ended", "payment_required". */
      code: string;
      /** Plain words for the person who hit it: what the plan allows and what to do. */
      message: string;
    };

/** One AI run's cost, reported after the provider answered (or failed after being billed). */
export type Usage = {
  kind: "run";
  clientId: string;
  siteId: string;
  runId: string;
  engineId: string;
  costUsd: number;
  at: Date;
};

export type Entitlements = {
  /** A name for logs and the health answer: "unlimited" by default. */
  name: string;
  check(tx: Tx, what: Limited, input: CheckInput): Promise<Verdict>;
  recordUsage(tx: Tx, usage: Usage): Promise<void>;
};

export const UNLIMITED: Entitlements = {
  name: "unlimited",
  check: async () => ({ ok: true }),
  recordUsage: async () => {},
};

let loaded: Promise<Entitlements> | null = null;

/** The process's implementation, loaded once. A path that doesn't load stops the process: billing must never silently turn off. */
export function entitlements(): Promise<Entitlements> {
  loaded ??= load(process.env.ALLSIGHT_ENTITLEMENTS?.trim() || "");
  return loaded;
}

async function load(path: string): Promise<Entitlements> {
  if (!path) return UNLIMITED;
  if (!path.startsWith("/")) throw new Error(`ALLSIGHT_ENTITLEMENTS must be an absolute path, not "${path}".`);
  const mod = (await import(path)) as { default?: Partial<Entitlements> };
  const impl = mod.default;
  if (!impl || typeof impl.check !== "function" || typeof impl.recordUsage !== "function") {
    throw new Error(`${path} must export default { name, check, recordUsage }.`);
  }
  return { name: impl.name || path, check: impl.check, recordUsage: impl.recordUsage } as Entitlements;
}

/** For tests: use this implementation (null: load from the environment again). */
export function setEntitlements(impl: Entitlements | null): void {
  loaded = impl ? Promise.resolve(impl) : null;
}

/** Checks, and refuses the request with 402 and the plan's words when the plan doesn't allow it. */
export async function requireEntitled(tx: Tx, what: Limited, input: CheckInput): Promise<void> {
  const verdict = await (await entitlements()).check(tx, what, input);
  if (!verdict.ok) throw new RequestError(402, verdict.code, verdict.message);
}
