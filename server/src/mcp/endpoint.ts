// /mcp: the MCP endpoint (D24), Streamable HTTP through the official SDK
// (@modelcontextprotocol/server and /node). It speaks MCP 2026-07-28, where
// every POST stands alone, and answers 2025-era clients' initialize
// handshake statelessly from the same tools, so older assistants work too.
// There are no sessions: GET and DELETE answer 405.
//
// Every request, before any tool runs:
//   1. Origin: a browser's request must come from the web app's own host
//      (BETTER_AUTH_URL), 403 otherwise; MCP clients send no Origin.
//   2. The bearer token: a personal access token (tokens.ts) or an OAuth
//      app's access token (oauth.ts). 401 when it is missing, unknown,
//      revoked or expired, with a WWW-Authenticate challenge naming the
//      protected resource metadata, where OAuth clients start (RFC 9728).
//   3. A rate limit per token: 120 requests a minute (429 with Retry-After).
//      In memory, which is right while one api process serves /mcp.
//   4. A fresh McpServer for the token's user (server.ts); each tool then
//      checks that user's access through tenant.ts.
//
// The server isn't public: the reverse proxy forwards only /mcp to it
// (README, MCP server).

import type { IncomingMessage, ServerResponse } from "node:http";
import { originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { mcpResourceUrl, webUrl } from "../config.ts";
import { log } from "../log.ts";
import { buildServer } from "./server.ts";
import { resolveToken, type Principal } from "./tokens.ts";

const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY = 1_000_000;

const UNAUTHORIZED: Record<string, string> = {
  missing: "Connect with OAuth, or send an AllSight personal access token as Authorization: Bearer <token> (create one in AllSight under your account).",
  invalid: "This AllSight access token isn't valid. Check that it was copied whole, or create a new one.",
  revoked: "This AllSight access token was revoked. Create a new one.",
  expired: "This AllSight access token has expired. Refresh it, or create a new one.",
};

/** Where /mcp's protected resource metadata is (RFC 9728 §3.1: the well-known path, then /mcp). */
export function resourceMetadataUrl(): string {
  const resource = new URL(mcpResourceUrl());
  return `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`;
}

let handler: ReturnType<typeof toNodeHandler> | undefined;

function mcpHandler() {
  if (!handler) {
    // The principal travels in authInfo, which the SDK hands to the factory as is.
    const mcp = createMcpHandler(
      ({ authInfo }) => {
        const principal = authInfo?.extra?.principal as Principal | undefined;
        if (!principal) throw new Error("MCP request without a resolved token.");
        return buildServer(principal);
      },
      { maxRequestBodySize: MAX_BODY, onerror: (err) => log.error("mcp:", err) },
    );
    handler = toNodeHandler(mcp, { maxRequestBodySize: MAX_BODY, onerror: (err) => log.error("mcp:", err) });
  }
  return handler;
}

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }));
}

const windows = new Map<string, { start: number; count: number }>();

/** Seconds until the token may call again, or 0 when it may now. */
function limited(tokenId: string, now = Date.now()): number {
  if (windows.size > 10_000) for (const [id, w] of windows) if (now - w.start >= RATE_WINDOW_MS) windows.delete(id);
  const w = windows.get(tokenId);
  if (!w || now - w.start >= RATE_WINDOW_MS) {
    windows.set(tokenId, { start: now, count: 1 });
    return 0;
  }
  w.count += 1;
  return w.count > RATE_LIMIT ? Math.ceil((w.start + RATE_WINDOW_MS - now) / 1000) : 0;
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!originValidation([new URL(webUrl()).hostname])(req, res)) return;

    const challenge = `Bearer realm="AllSight", resource_metadata="${resourceMetadataUrl()}", scope="read write"`;
    const header = String(req.headers.authorization ?? "");
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1];
    if (!bearer) return rpcError(res, 401, UNAUTHORIZED.missing!, { "www-authenticate": challenge });
    const resolved = await resolveToken(bearer);
    if (!resolved.ok) {
      const message = UNAUTHORIZED[resolved.reason]!;
      return rpcError(res, 401, message, { "www-authenticate": `${challenge}, error="invalid_token", error_description="${message}"` });
    }
    const wait = limited(resolved.principal.tokenId);
    if (wait) return rpcError(res, 429, `Too many requests: up to ${RATE_LIMIT} a minute per token. Try again in ${wait} s.`, { "retry-after": String(wait) });

    // The token's id stands in for the token: the token itself goes no further than resolveToken.
    const auth: AuthInfo = {
      token: resolved.principal.tokenId,
      clientId: resolved.principal.tokenId,
      scopes: resolved.principal.readOnly ? ["read"] : ["read", "write"],
      extra: { principal: resolved.principal },
    };
    await mcpHandler()(Object.assign(req, { auth }), res);
  } catch (err) {
    log.error("mcp request failed:", err);
    if (!res.headersSent) rpcError(res, 500, "Something went wrong on the AllSight server.");
    else res.end();
  }
}

/** For tests: forget the rate-limit windows. */
export function resetRateLimits() {
  windows.clear();
}
