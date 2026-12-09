import { forwardRegistration, preflight } from "@/lib/oauth";

// Dynamic client registration (RFC 7591, server/src/mcp/oauth.ts): how Claude and ChatGPT register themselves.
export const POST = forwardRegistration;
export const OPTIONS = preflight;
