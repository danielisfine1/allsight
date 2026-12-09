import { jsonReply, oauthMetadata, preflight } from "@/lib/oauth";

// Authorization server metadata (RFC 8414) for the MCP server's OAuth
// (server/src/mcp/oauth.ts). Also served as openid-configuration, where some
// clients look first.
export const dynamic = "force-dynamic";
export async function GET() {
  return jsonReply(200, (await oauthMetadata()).authorizationServer);
}
export const OPTIONS = preflight;
