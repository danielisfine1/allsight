import { forwardForm, preflight } from "@/lib/oauth";

// The OAuth token endpoint (server/src/mcp/oauth.ts): codes and refresh tokens for access tokens.
export const POST = (request: Request) => forwardForm("/internal/oauth/token", request);
export const OPTIONS = preflight;
