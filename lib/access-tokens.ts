import "server-only";
import { callServer, serverUrl } from "./server";

// Personal access tokens for the MCP server (D24), from the server
// (server/src/mcp/tokens.ts). A token stands for its user: an AI assistant
// that sends it to /mcp sees exactly what the user sees. Server code only,
// after checking the session; pass the signed-in user's id.

export type AccessToken = {
  id: string;
  name: string;
  last4: string;
  /** Can't log decisions, whatever the user's role. */
  readOnly: boolean;
  status: "active" | "revoked" | "expired";
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** Makes a token; `token` is in this answer only and is never stored. 409 limit_reached past 25 live tokens. */
export function createAccessToken(userId: string, input: { name: string; readOnly: boolean; expiresInDays: number | null }) {
  return callServer<{ token: string; accessToken: AccessToken }>("/internal/access-tokens/create", {
    userId,
    name: input.name,
    readOnly: input.readOnly,
    ...(input.expiresInDays ? { expiresInDays: input.expiresInDays } : {}),
  });
}

/** The user's tokens, newest first, revoked and expired ones included. */
export function listAccessTokens(userId: string) {
  return callServer<{ accessTokens: AccessToken[] }>("/internal/access-tokens/list", { userId });
}

export function revokeAccessToken(userId: string, tokenId: string) {
  return callServer<{ accessToken: AccessToken }>("/internal/access-tokens/revoke", { userId, tokenId });
}

/**
 * Where assistants reach the MCP server: /mcp on the app's own https address
 * (the reverse proxy sends that one path to the server, README "MCP
 * server"), or the server itself in local development.
 */
export function mcpUrl(): string {
  const app = process.env.BETTER_AUTH_URL;
  return app?.startsWith("https://") ? new URL("/mcp", app).href : serverUrl("/mcp");
}
