// What a pasted token can do. Cloudflare has no endpoint that lists a scoped
// token's own permissions (reading a token's policies needs "API Tokens Read",
// which a scoped token won't have), so we verify it and then probe:
//
//   Zone Read       GET /zones answers
//   Analytics Read  the GraphQL settings query answers for the zone
//
// The settings answer also carries the zone plan's limits for the adaptive
// dataset (history, window per query, page size, fields), which the crawler
// query must honour. Token prefixes: cfat_ = account-owned (verified under its
// account), cfut_ or none = user token.
// https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/

import { CloudflareError, type CloudflareClient } from "./client.ts";

export type TokenStatus = {
  id: string;
  status: "active" | "disabled" | "expired" | string;
  expiresOn: string | null;
  notBefore: string | null;
  kind: "account" | "user";
};

export type Zone = {
  id: string;
  name: string;
  status: string;
  paused: boolean;
  accountId: string | null;
  accountName: string | null;
  /** plan.legacy_id, e.g. "free", "pro", "business", "enterprise". */
  plan: string | null;
};

/** settings { httpRequestsAdaptiveGroups { … } } for one zone. */
export type AdaptiveLimits = {
  enabled: boolean;
  /** How far back a query may reach. */
  notOlderThanSeconds: number;
  /** The widest time range in one query. */
  maxDurationSeconds: number;
  maxPageSize: number;
  maxNumberOfFields: number;
  availableFields: string[];
};

export function tokenKind(token: string): TokenStatus["kind"] {
  return token.startsWith("cfat_") ? "account" : "user";
}

export async function verifyToken(client: CloudflareClient, token: string, accountId?: string | null): Promise<TokenStatus> {
  const kind = tokenKind(token);
  if (kind === "account" && !accountId) throw new CloudflareError("bad_request", null, "An account token (cfat_) is verified under its account: the account id is needed.");
  const path = kind === "account" ? `/accounts/${accountId}/tokens/verify` : "/user/tokens/verify";
  const { result } = await client.rest<{ id: string; status: string; expires_on?: string; not_before?: string }>(path);
  return { id: result.id, status: result.status, expiresOn: result.expires_on ?? null, notBefore: result.not_before ?? null, kind };
}

type ZoneResult = {
  id: string;
  name: string;
  status: string;
  paused?: boolean;
  account?: { id?: string; name?: string };
  plan?: { legacy_id?: string };
};

/** Every zone the token can read, 50 per page (the API's maximum). */
export async function listZones(client: CloudflareClient): Promise<Zone[]> {
  const zones: Zone[] = [];
  for (let page = 1; ; page++) {
    const { result, resultInfo } = await client.rest<ZoneResult[]>("/zones", { page, per_page: 50 });
    for (const z of result) {
      zones.push({
        id: z.id,
        name: z.name,
        status: z.status,
        paused: z.paused ?? false,
        accountId: z.account?.id ?? null,
        accountName: z.account?.name ?? null,
        plan: z.plan?.legacy_id ?? null,
      });
    }
    if (!resultInfo || page >= resultInfo.totalPages || result.length === 0) return zones;
  }
}

const SETTINGS_QUERY = `query ZoneAdaptiveSettings($zoneTag: string) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      settings {
        httpRequestsAdaptiveGroups {
          enabled
          notOlderThan
          maxDuration
          maxPageSize
          maxNumberOfFields
          availableFields
        }
      }
    }
  }
}`;

type SettingsData = {
  viewer: {
    zones: Array<{
      settings: {
        httpRequestsAdaptiveGroups: {
          enabled: boolean;
          notOlderThan: number;
          maxDuration: number;
          maxPageSize: number;
          maxNumberOfFields: number;
          availableFields?: string[];
        } | null;
      };
    }>;
  };
};

export async function adaptiveLimits(client: CloudflareClient, zoneId: string): Promise<AdaptiveLimits> {
  const data = await client.graphql<SettingsData>(SETTINGS_QUERY, { zoneTag: zoneId });
  const node = data.viewer.zones[0]?.settings.httpRequestsAdaptiveGroups;
  if (!node) throw new CloudflareError("permission", 200, `GraphQL: no settings for zone ${zoneId} (not visible to this token).`);
  return {
    enabled: node.enabled,
    notOlderThanSeconds: node.notOlderThan,
    maxDurationSeconds: node.maxDuration,
    maxPageSize: node.maxPageSize,
    maxNumberOfFields: node.maxNumberOfFields,
    availableFields: node.availableFields ?? [],
  };
}

export type TokenInspection = {
  /** null when it couldn't be verified (an account token whose account we couldn't see). */
  token: TokenStatus | null;
  permissions: { zoneRead: boolean; analyticsRead: boolean | null };
  zones: Zone[];
  /** For the zone asked about: its adaptive-dataset limits, when Analytics Read works. */
  zone: { id: string; limits: AdaptiveLimits | null; error: string | null } | null;
};

/**
 * Verifies a token and probes what it can read. Throws only when the token
 * itself is rejected (auth); missing permissions come back as false.
 */
export async function inspectToken(client: CloudflareClient, token: string, options: { zoneId?: string; accountId?: string } = {}): Promise<TokenInspection> {
  let zones: Zone[] = [];
  let zoneRead = true;
  try {
    zones = await listZones(client);
  } catch (err) {
    if (!(err instanceof CloudflareError) || err.kind !== "permission") throw err;
    zoneRead = false;
  }

  const accountId = options.accountId ?? zones.find((z) => z.id === options.zoneId)?.accountId ?? zones[0]?.accountId ?? null;
  let status: TokenStatus | null = null;
  if (tokenKind(token) === "user" || accountId) status = await verifyToken(client, token, accountId);

  let zone: TokenInspection["zone"] = null;
  let analyticsRead: boolean | null = null;
  if (options.zoneId) {
    try {
      zone = { id: options.zoneId, limits: await adaptiveLimits(client, options.zoneId), error: null };
      analyticsRead = true;
    } catch (err) {
      if (!(err instanceof CloudflareError) || (err.kind !== "permission" && err.kind !== "auth")) throw err;
      zone = { id: options.zoneId, limits: null, error: err.message };
      analyticsRead = false;
    }
  }
  return { token: status, permissions: { zoneRead, analyticsRead }, zones, zone };
}
