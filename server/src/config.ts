// Settings from the environment. The npm scripts load the repo-root .env with
// --env-file-if-exists; variables already set in the real environment win.

import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo root: relative paths in .env are read against it. */
export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function path(name: string, fallback: string): string {
  const value = process.env[name] || fallback;
  return isAbsolute(value) ? value : resolve(REPO_ROOT, value);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return value;
}

function integer(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new Error(`${name} must be a whole number, got "${raw}"`);
  return value;
}

function database(userVar: string, passwordVar: string) {
  return {
    host: process.env.POSTGRES_HOST || "127.0.0.1",
    port: integer("POSTGRES_PORT", 5434),
    database: required("POSTGRES_DB"),
    user: required(userVar),
    password: required(passwordVar),
  };
}

/** The app role: reads and writes rows, cannot change the schema. The web app's role. */
export const appDatabase = () => database("DB_APP_USER", "DB_APP_PASSWORD");

/**
 * The server's role (api and worker): the app role's rows plus the
 * credentials vault (secrets_rw, 05 §6). A workspace whose .env predates it
 * falls back to the app role, which works for everything but the vault
 * (README, Database: the one-time step).
 */
export function serverDatabase() {
  if (process.env.DB_SERVER_USER) return database("DB_SERVER_USER", "DB_SERVER_PASSWORD");
  return database("DB_APP_USER", "DB_APP_PASSWORD");
}

export const hasServerRole = () => Boolean(process.env.DB_SERVER_USER);

/** The owner role: owns the schema and runs migrations. */
export const ownerDatabase = () => database("POSTGRES_USER", "POSTGRES_PASSWORD");

export const httpServer = () => ({
  // SERVER_LISTEN_HOST overrides where it listens (0.0.0.0 inside a container,
  // so the host can publish /mcp); SERVER_HOST stays where the web app calls it.
  host: process.env.SERVER_LISTEN_HOST || process.env.SERVER_HOST || "127.0.0.1",
  port: integer("SERVER_PORT", 4050),
});

/**
 * The public collector (collector.ts): POST /v1/events, behind the reverse
 * proxy. Its port defaults to SERVER_PORT + 500 (4550 next to 4050), so every
 * Superset workspace gets its own without another setting.
 */
export const collectorServer = () => ({
  host: process.env.COLLECTOR_HOST || "127.0.0.1",
  port: integer("COLLECTOR_PORT", httpServer().port + 500),
});

/**
 * Where client sites send events, as the setup screens show it: the
 * collector's public origin behind the reverse proxy (COLLECTOR_PUBLIC_URL,
 * e.g. https://allsight.example.com), else this machine's collector.
 */
export function collectorEndpoint(): string {
  const local = collectorServer();
  const origin = process.env.COLLECTOR_PUBLIC_URL || `http://${local.host === "0.0.0.0" ? "127.0.0.1" : local.host}:${local.port}`;
  return `${origin.replace(/\/+$/, "")}/v1/events`;
}

/**
 * The collector's limits (05 §3): requests per second and burst, per key and
 * per client IP, and how many reverse proxies stand in front of it (0: the
 * socket's address is the client; 1: the last X-Forwarded-For entry, Caddy's;
 * 2: the one before it, behind Cloudflare and Caddy).
 */
export const collectorLimits = () => ({
  perKey: integer("COLLECTOR_RATE_PER_KEY", 50),
  burstPerKey: integer("COLLECTOR_BURST_PER_KEY", 300),
  perIp: integer("COLLECTOR_RATE_PER_IP", 100),
  burstPerIp: integer("COLLECTOR_BURST_PER_IP", 600),
  proxyHops: integer("COLLECTOR_PROXY_HOPS", 0),
});

// ---- W5-H: the tracking tag ----

/**
 * The tag's limits (05 §3 control 4), requests per second and burst: per
 * visitor IP (people, a few page views a minute; offices share an address),
 * per tag (a whole site's visitors) and per visitor (the daily hash).
 */
export const tagLimits = () => ({
  perIp: integer("TAG_RATE_PER_IP", 5),
  burstPerIp: integer("TAG_BURST_PER_IP", 60),
  perTag: integer("TAG_RATE_PER_TAG", 100),
  burstPerTag: integer("TAG_BURST_PER_TAG", 1000),
  perVisitor: integer("TAG_RATE_PER_VISITOR", 1),
  burstPerVisitor: integer("TAG_BURST_PER_VISITOR", 30),
});

/** The tag's script and endpoint as sites reach them: next to /v1/events on the collector's public origin. */
export function tagUrls(): { script: string; endpoint: string } {
  const origin = collectorEndpoint().replace(/\/v1\/events$/, "");
  return { script: `${origin}/v1/tag.js`, endpoint: `${origin}/v1/tag` };
}

/** The shared secret the web app sends to the /internal endpoints; "" when unset. */
export const internalToken = () => process.env.SERVER_INTERNAL_TOKEN || "";

/** The web app's public address, for links the server writes (emails, redirects). */
export const webUrl = () => (process.env.BETTER_AUTH_URL || "http://localhost:3050").replace(/\/+$/, "");

/**
 * The MCP server's public URL, the OAuth "resource" (RFC 8707): /mcp on the
 * web app's https address (the reverse proxy sends it to this server), or
 * this server itself in local development. lib/access-tokens.ts mcpUrl()
 * says the same for the web app.
 */
export function mcpResourceUrl(): string {
  const app = webUrl();
  if (app.startsWith("https://")) return `${app}/mcp`;
  const host = process.env.SERVER_HOST && process.env.SERVER_HOST !== "0.0.0.0" ? process.env.SERVER_HOST : "127.0.0.1";
  return `http://${host}:${integer("SERVER_PORT", 4050)}/mcp`;
}

/**
 * The key-encryption key's file (05 §1): the one setting that is a path to a
 * secret instead of the secret, so the key stays out of .env, which the web
 * app and the Postgres container also read.
 */
export const kekFile = () => path("CREDENTIALS_KEK_FILE", "server/var/credentials.kek");

/** Object storage for raw bodies. Only the filesystem driver exists so far. */
export function blobStore() {
  const driver = process.env.BLOB_DRIVER || "fs";
  if (driver !== "fs") throw new Error(`BLOB_DRIVER "${driver}" isn't built yet; use fs.`);
  return { driver, dir: path("BLOB_DIR", "server/var/blobs") } as const;
}

/** OpenAI's key for prompt runs; "" when unset (runs then fail with no_api_key). */
export const openaiApiKey = () => process.env.OPENAI_API_KEY || "";

/** Each answer engine provider's key, and the variable it comes from; "" when unset. */
export const PROVIDER_KEY_VARS = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", perplexity: "PERPLEXITY_API_KEY" } as const;
export const providerApiKey = (provider: keyof typeof PROVIDER_KEY_VARS) => process.env[PROVIDER_KEY_VARS[provider]] || "";

/** A client's monthly LLM spending cap in USD, until plans set it (D8, 04 BR9). */
export function monthlyBudgetUsd(): number {
  const raw = process.env.CLIENT_MONTHLY_BUDGET_USD;
  if (!raw) return 25;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`CLIENT_MONTHLY_BUDGET_USD must be a number of dollars, got "${raw}"`);
  return value;
}

// ---- W5-E: site fetches and the renderer (D21) ----

/** Milliseconds between two requests AllSight's own fetcher makes to one host: BD sites drop bursts. */
export const siteFetchIntervalMs = () => integer("SITE_FETCH_INTERVAL_MS", 3000);

/**
 * The headless browser the worker renders watched pages with (a
 * chromedp/headless-shell container's DevTools address, e.g.
 * http://renderer:9222); "" means none, and "readable without JavaScript"
 * falls back to reading the raw HTML only.
 */
export const rendererUrl = () => (process.env.RENDERER_URL || "").replace(/\/+$/, "");

// ---- W5-D: Google OAuth for GA4 ----

/**
 * The Google Cloud OAuth client GA4 connects with, and the one redirect URI
 * registered on it: the web app's /api/oauth/google/callback (the client
 * must list it exactly). Empty id or secret: GA4 can't be connected here.
 */
export const googleOAuth = () => ({
  clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || "",
  clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
  redirectUri: `${webUrl()}/api/oauth/google/callback`,
});
