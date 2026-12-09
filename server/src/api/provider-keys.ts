// A client's own answer engine API keys (backend only, no UI yet). A prompt
// run uses its client's key for the engine's provider when there is one,
// else the server's (OPENAI_API_KEY and the others in .env).
//
//   POST /internal/clients/provider-keys/list   { userId, clientId } → { keys: [{ provider, last4, createdAt }] }
//   POST /internal/clients/provider-keys/set    { userId, clientId, provider, key } → { key: { provider, last4, createdAt } }
//   POST /internal/clients/provider-keys/remove { userId, clientId, provider } → { removed }
//
// Owners and admins only. The key is stored encrypted (server/src/vault.ts)
// and never answered back: listings show its last four characters.

import { PROVIDER_KEY_VARS, providerApiKey } from "../config.ts";
import { invalid, uuid, type Body, type Route } from "../http.ts";
import { MANAGE, withTenant, type Tx } from "../tenant.ts";
import { deleteProviderKey, listProviderKeys, readProviderKey, storeProviderKey } from "../vault.ts";

export type Provider = keyof typeof PROVIDER_KEY_VARS;
const PROVIDERS = Object.keys(PROVIDER_KEY_VARS) as Provider[];

function provider(body: Body): Provider {
  const value = body.provider;
  if (typeof value !== "string" || !PROVIDERS.includes(value as Provider)) throw invalid(`provider must be one of ${PROVIDERS.join(", ")}.`);
  return value as Provider;
}

function apiKey(body: Body): string {
  const value = typeof body.key === "string" ? body.key.trim() : "";
  if (value.length < 20 || value.length > 500 || /\s/.test(value)) throw invalid("key must be the provider's API key: 20 to 500 characters, no spaces.");
  return value;
}

/** The key a client's runs on this provider use: its own, else the server's; "" when neither is set. */
export async function providerKeyFor(tx: Tx, clientId: string, p: Provider): Promise<{ key: string; source: "client" | "server" | "none" }> {
  const own = await readProviderKey(tx, clientId, p);
  if (own) return { key: own.reveal().key, source: "client" };
  const server = providerApiKey(p);
  return { key: server, source: server ? "server" : "none" };
}

/** The providers a client has its own key for. */
export async function clientProviders(tx: Tx, clientId: string): Promise<Set<string>> {
  return new Set((await listProviderKeys(tx, clientId)).map((k) => k.provider));
}

export async function listKeys(body: Body) {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => ({ keys: await listProviderKeys(tx, clientId) }));
}

export async function setKey(body: Body) {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  const p = provider(body);
  const key = apiKey(body);
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => {
    await storeProviderKey(tx, clientId, p, key, userId);
    const stored = (await listProviderKeys(tx, clientId)).find((k) => k.provider === p)!;
    return { key: stored };
  });
}

export async function removeKey(body: Body) {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  const p = provider(body);
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => ({ removed: await deleteProviderKey(tx, clientId, p) }));
}

export const providerKeyRoutes: Route[] = [
  ["/internal/clients/provider-keys/list", listKeys],
  ["/internal/clients/provider-keys/set", setKey],
  ["/internal/clients/provider-keys/remove", removeKey],
];
