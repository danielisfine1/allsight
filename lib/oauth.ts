import "server-only";
import { callServer } from "./server";

// OAuth for the MCP server (server/src/mcp/oauth.ts): what lets claude.ai,
// Claude Desktop's connectors and ChatGPT connect to /mcp by signing in here.
// The server holds the clients, codes, grants and tokens; the web app shows
// the consent screen and forwards the protocol endpoints (/oauth/token,
// /oauth/register, /oauth/revoke, /.well-known/*) as they are, so the
// reverse proxy sends them nowhere new.

export type ConnectedApp = {
  id: string;
  appName: string;
  appUri: string | null;
  /** Can't log decisions, whatever the user's role. */
  readOnly: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

type Metadata = { authorizationServer: Record<string, unknown>; protectedResource: Record<string, unknown> };
type Reply = { oauth: { status: number; body: unknown } };

export const oauthMetadata = () => callServer<Metadata>("/internal/oauth/metadata", {});

export function checkAuthorization(input: { clientId: string; redirectUri?: string; resource?: string }) {
  return callServer<{ client: { name: string; uri: string | null }; redirectUri: string; redirectHost: string; resourceOk: boolean; issuer: string }>("/internal/oauth/check", input);
}

/** After checking the session: a code for the app, for the signed-in user. */
export function approveAuthorization(userId: string, input: { clientId: string; redirectUri: string; codeChallenge: string; readOnly: boolean }) {
  return callServer<{ code: string; iss: string }>("/internal/oauth/approve", { userId, ...input });
}

export const listConnectedApps = (userId: string) => callServer<{ grants: ConnectedApp[] }>("/internal/oauth/grants/list", { userId });
export const revokeConnectedApp = (userId: string, grantId: string) => callServer<{ grant: ConnectedApp }>("/internal/oauth/grants/revoke", { userId, grantId });

// ---- the public protocol endpoints ----

/** Any origin: OAuth's token and registration endpoints are called by apps, some from a browser (PKCE protects them). */
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
};

export function preflight() {
  return new Response(null, { status: 204, headers: CORS });
}

export function jsonReply(status: number, body: unknown) {
  return Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
}

/** Sends a form-encoded request (token, revoke) to the server and its reply back. */
export async function forwardForm(path: string, request: Request): Promise<Response> {
  const form = (await request.text()).slice(0, 100_000);
  const { oauth } = await callServer<Reply>(path, { form, authorization: request.headers.get("authorization") ?? "" });
  return jsonReply(oauth.status, oauth.body);
}

export async function forwardRegistration(request: Request): Promise<Response> {
  const metadata = await request.json().catch(() => null);
  const { oauth } = await callServer<Reply>("/internal/oauth/register", { metadata });
  return jsonReply(oauth.status, oauth.body);
}
