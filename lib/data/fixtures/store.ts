// What users change while the answers are fixtures: organizations and sites
// made through onboarding, prompts, manual runs, decisions and reviewed
// detected changes. Kept in memory on globalThis, so it survives hot reloads
// and is shared by pages and server actions in one process; a restart resets
// it to the seeds. The next wave drops this file: the server stores all of it.

import type { Decision, DetectedChange, Organization, Prompt } from "../types";
import type { SiteProfile, Step } from "./sites";

/** How a prompt's runs are drawn: multipliers on the site's rates, per-engine changes, the own pages it tends to cite. */
export type PromptGen = {
  mention: number;
  citation: number;
  steps?: Partial<Record<string, Step[]>>;
  pages: { path: string; w: number; boost?: Step }[];
};

export type PromptRecord = Prompt & {
  gen: PromptGen;
  /** When it wasn't running (paused or archived); the last one is open while it still isn't. */
  inactive: { from: string; to?: string }[];
  /** Made with "Create and run now": the first runs start straight away instead of at the next slot. */
  runOnCreate?: boolean;
};

export type ManualRun = { promptId: string; engineId: string; at: number; seq: number };

/** A site added through onboarding: its profile, and the timestamps its state is derived from. */
export type CreatedSite = {
  ownerId: string;
  profile: SiteProfile;
  createdAt: number;
  cloudflare?: { connectedAt: number; zone: string; plan: string; last4: string; kind: "account" | "user"; logsEdit: boolean; addedBy: string };
  /** Saved in the brand step of onboarding. */
  brandSaved?: boolean;
};

export type Store = {
  orgs: { ownerId: string; org: Organization; timezone: string }[];
  sites: Map<string, CreatedSite>;
  prompts: Map<string, PromptRecord[]>;
  manualRuns: Map<string, ManualRun[]>;
  decisions: Map<string, Decision[]>;
  detected: Map<string, DetectedChange[]>;
  /** A replaced Cloudflare token on a demo site. */
  tokens: Map<string, { last4: string; kind: "account" | "user"; addedAt: number; addedBy: string }>;
  /** Bumped on every change, so memoized fixtures know to recompute. */
  version: number;
  seq: number;
};

const holder = globalThis as typeof globalThis & { __gatekeeperFixtures?: Store };

export const store: Store = (holder.__gatekeeperFixtures ??= {
  orgs: [],
  sites: new Map(),
  prompts: new Map(),
  manualRuns: new Map(),
  decisions: new Map(),
  detected: new Map(),
  tokens: new Map(),
  version: 0,
  seq: 0,
});

export function changed(): void {
  store.version++;
}

/** A short id that sorts by creation: "p_k3x9a2". */
export function newId(prefix: string): string {
  store.seq++;
  return `${prefix}_${Date.now().toString(36).slice(-4)}${store.seq.toString(36)}`;
}
