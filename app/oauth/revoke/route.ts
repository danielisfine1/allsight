import { forwardForm, preflight } from "@/lib/oauth";

// OAuth token revocation (RFC 7009, server/src/mcp/oauth.ts).
export const POST = (request: Request) => forwardForm("/internal/oauth/revoke", request);
export const OPTIONS = preflight;
