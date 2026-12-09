// Connections to providers: /internal/connections/cloudflare/create,
// /internal/connections/cloudflare/attach-zone, /internal/connections/check,
// /internal/connections/list. The logic is in connections/cloudflare.ts.

import { uuid, type Body } from "../http.ts";
import { attachZone, checkConnection, createConnection, listConnections } from "../connections/cloudflare.ts";
import { invalid } from "../http.ts";

export const createCloudflare = (body: Body) => createConnection({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), token: body.token });

export function attachCloudflareZone(body: Body) {
  const zoneId = body.zoneId;
  if (typeof zoneId !== "string" || !/^[0-9a-f]{32}$/.test(zoneId)) throw invalid("zoneId must be a Cloudflare zone id (32 hex characters).");
  return attachZone({ userId: uuid(body, "userId"), connectionId: uuid(body, "connectionId"), zoneId });
}

export const check = (body: Body) => checkConnection({ userId: uuid(body, "userId"), connectionId: uuid(body, "connectionId") });

export const list = (body: Body) => listConnections({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId") });
