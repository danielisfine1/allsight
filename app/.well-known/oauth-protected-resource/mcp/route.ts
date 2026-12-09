import { jsonReply, oauthMetadata, preflight } from "@/lib/oauth";

// /mcp's protected resource metadata (RFC 9728): which authorization server
// issues its tokens. The reverse proxy sends /mcp to the server and this
// path here (server/src/mcp/oauth.ts).
export const dynamic = "force-dynamic";
export async function GET() {
  return jsonReply(200, (await oauthMetadata()).protectedResource);
}
export const OPTIONS = preflight;
