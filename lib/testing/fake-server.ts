// A stand-in for the AllSight server (server/src/index.ts) in the web tests:
// answers /internal calls from a table, records what lib/data sent, and
// points lib/server.ts at itself through SERVER_HOST / SERVER_PORT. Start it
// before importing lib/data, which reads the environment when it loads.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type Call = { path: string; body: Record<string, unknown>; token: string | undefined };
export type Answer = (body: Record<string, unknown>) => [status: number, json: unknown];

export async function startFakeServer(routes: Record<string, Answer>) {
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    const path = req.url ?? "/";
    calls.push({ path, body, token: req.headers["x-internal-token"] as string | undefined });
    const route = routes[path];
    const [status, json] = route ? route(body) : [404, { error: { code: "not_found", message: "no such endpoint" } }];
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.SERVER_HOST = "127.0.0.1";
  process.env.SERVER_PORT = String((server.address() as AddressInfo).port);
  process.env.SERVER_INTERNAL_TOKEN = "web-test-token";
  return { calls, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
