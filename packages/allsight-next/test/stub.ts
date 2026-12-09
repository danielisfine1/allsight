// A stand-in for AllSight's ingest endpoint, for the tests and the
// integration run. It records every POST and answers the way `mode` says:
// accepted, an error status, slowly, with garbage, or not in HTTP at all.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type StubMode =
  | { kind: "ok" }
  | { kind: "status"; status: number; headers?: Record<string, string> }
  | { kind: "slow"; ms: number }
  | { kind: "garbage" }
  | { kind: "broken" };

export type Received = { path: string; authorization: string | undefined; contentType: string | undefined; raw: string; body: unknown; at: number };

export type Stub = {
  url: string;
  received: Received[];
  mode: StubMode;
  /** Resolves once `count` POSTs have arrived; rejects after `ms`. */
  waitFor(count: number, ms: number): Promise<void>;
  close(): Promise<void>;
};

export async function startStub(port = 0): Promise<Stub> {
  const received: Received[] = [];
  const stub: Stub = {
    url: "",
    received,
    mode: { kind: "ok" },
    async waitFor(count, ms) {
      const until = Date.now() + ms;
      while (received.length < count) {
        if (Date.now() > until) throw new Error(`stub: ${received.length} of ${count} POSTs after ${ms} ms`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    close: () => close(server),
  };
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      const raw = Buffer.concat(parts).toString("utf8");
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      received.push({
        path: req.url ?? "",
        authorization: req.headers.authorization,
        contentType: req.headers["content-type"],
        raw,
        body,
        at: Date.now(),
      });
      const mode = stub.mode;
      if (mode.kind === "ok") {
        res.writeHead(202).end();
      } else if (mode.kind === "status") {
        res.writeHead(mode.status, mode.headers).end(JSON.stringify({ error: "stub", detail: "as asked" }));
      } else if (mode.kind === "slow") {
        const timer = setTimeout(() => res.writeHead(202).end(), mode.ms);
        res.on("close", () => clearTimeout(timer));
      } else if (mode.kind === "garbage") {
        res.writeHead(200, { "content-type": "application/json" }).end("\u0000{not json at all");
      } else {
        req.socket.end("NOT HTTP AT ALL\r\n\r\n");
        req.socket.destroy();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

/** A local URL nothing listens on: connections are refused. */
export async function deadUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await close(server);
  return `http://127.0.0.1:${port}`;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}
