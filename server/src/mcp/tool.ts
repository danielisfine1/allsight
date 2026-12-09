// Registering a tool: its input is a strict zod object, so an argument the
// tool doesn't know (a filter it can't apply) is refused with a message, never
// silently dropped; its result is the structured content, also serialized as
// text for clients that only read text (MCP tools, Structured Content).
// Errors a model can act on (no such site, a bad range, a role that can't do
// this) come back as tool errors with their message; anything else is logged
// and reported as a server error, with no details.

import type { McpServer, ToolCallback } from "@modelcontextprotocol/server";
import type * as z from "zod";
import { RequestError } from "../http.ts";
import { log } from "../log.ts";
import { UrlNormError } from "../url-norm.ts";

export type ToolSpec<I extends z.ZodObject, O extends z.ZodObject> = {
  title: string;
  description: string;
  input: I;
  output: O;
  /** Changes data (log_decision); every other tool only reads. */
  writes?: boolean;
};

export function addTool<I extends z.ZodObject, O extends z.ZodObject>(
  server: McpServer,
  name: string,
  spec: ToolSpec<I, O>,
  run: (args: z.output<I>) => Promise<z.output<O>>,
) {
  const annotations = spec.writes
    ? { title: spec.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    : { title: spec.title, readOnlyHint: true, openWorldHint: false };
  const callback = async (args: z.output<I>) => {
    try {
      const result = await run(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown> };
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: messageOf(name, err) }] };
    }
  };
  // The SDK infers args through Standard Schema, which TypeScript can't reduce to z.output<I> for a generic I.
  server.registerTool(
    name,
    { title: spec.title, description: spec.description, inputSchema: spec.input, outputSchema: spec.output, annotations },
    callback as unknown as ToolCallback<I>,
  );
}

function messageOf(name: string, err: unknown): string {
  if (err instanceof RequestError) return err.message;
  if (err instanceof UrlNormError) return err.message;
  log.error(`mcp ${name} failed:`, err);
  return "Something went wrong on the AllSight server. Try again later.";
}
