// Integration: real Next.js apps with the packed library. For each case it
// copies test/fixture into a temp dir, adds the proxy.ts / middleware.ts from
// the README (so the documented code is what's tested), installs that Next
// version and the .tgz from `npm pack`, builds, serves, and sends requests:
// AI crawlers to pages, robots.txt, sitemap.xml, llms.txt and an image, people
// from ChatGPT, and ordinary people. A stub AllSight checks what arrives. It
// also checks every response is the same with the library on and off, and
// that a slow AllSight doesn't slow responses.
//
//   npm run test:integration                 every case (needs the npm registry; a few minutes)
//   npm run test:integration -- next14       only the cases named
//   KEEP=1 npm run test:integration          keep the temp dirs

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { batchProblems } from "./contract.js";
import { CRAWLER_UAS, KEY, OTHER_UAS } from "./helpers.js";
import { startStub, type Stub } from "./stub.js";
import type { IngestBatch, IngestEvent } from "../src/types.js";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("./fixture", import.meta.url));
const README = readFileSync(join(PACKAGE_DIR, "README.md"), "utf8");

/** The README's code block that starts with `// <file>`. */
function readmeBlock(file: string): string {
  const found = README.match(new RegExp(`\`\`\`ts\\n(// ${file.replace(".", "\\.")}\\n[\\s\\S]*?)\`\`\``));
  assert.ok(found, `README has a block for ${file}`);
  return found[1];
}

/** An app that already has a middleware / proxy and wraps it (its response header must survive). */
function wrapped(exportName: "middleware" | "proxy"): string {
  const matcher = readmeBlock("proxy.ts").match(/matcher: \[.*\]/)?.[0];
  return `import { NextResponse, type NextRequest } from "next/server";
import { withAllSight } from "@allsight/next";

function existing(request: NextRequest) {
  const response = NextResponse.next();
  response.headers.set("x-fixture", request.nextUrl.pathname === "/" ? "home" : "kept");
  return response;
}

export const ${exportName} = withAllSight(existing);

export const config = {
  ${matcher},
};
`;
}

type Case = {
  name: string;
  next: string;
  react: string;
  file: "proxy.ts" | "middleware.ts";
  code: string;
  runtime: "edge" | "nodejs";
  wraps: boolean;
};

const CASES: Case[] = [
  { name: "next14", next: "14.2", react: "18", file: "middleware.ts", code: readmeBlock("middleware.ts"), runtime: "edge", wraps: false },
  { name: "next15", next: "15.5", react: "19", file: "middleware.ts", code: wrapped("middleware"), runtime: "edge", wraps: true },
  {
    name: "next15-node",
    next: "15.5",
    react: "19",
    file: "middleware.ts",
    code: readmeBlock("middleware.ts").replace("export const config = {", 'export const config = {\n  runtime: "nodejs",'),
    runtime: "nodejs",
    wraps: false,
  },
  { name: "next16.2", next: "16.2", react: "19", file: "proxy.ts", code: readmeBlock("proxy.ts"), runtime: "nodejs", wraps: false },
  { name: "next16.4", next: "16.4", react: "19", file: "proxy.ts", code: wrapped("proxy"), runtime: "nodejs", wraps: true },
];

const only = process.argv.slice(2);
const cases = only.length > 0 ? CASES.filter((c) => only.includes(c.name)) : CASES;
const keep = process.env.KEEP === "1";

// A 1×1 PNG, so the image request has something to serve.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

let root: string;
let tarball: string;
let stub: Stub;

before(() => {
  root = mkdtempSync(join(tmpdir(), "allsight-next-it-"));
  execFileSync("npm", ["pack", "--pack-destination", root, "--loglevel=error"], { cwd: PACKAGE_DIR, stdio: ["ignore", "ignore", "inherit"] });
  const packed = readdirSync(root).find((name) => /^allsight-next-.*\.tgz$/.test(name));
  assert.ok(packed, "npm pack made allsight-next-<version>.tgz");
  tarball = join(root, packed);
});

before(async () => {
  stub = await startStub();
});

after(async () => {
  await stub?.close();
  if (!keep && root) rmSync(root, { recursive: true, force: true });
  else if (root) console.log(`kept ${root}`);
});

for (const c of cases) {
  test(`${c.name}: next@${c.next} ${c.file} (${c.runtime})`, { timeout: 10 * 60_000 }, async (t) => {
    const dir = join(root, c.name);
    cpSync(FIXTURE_DIR, dir, { recursive: true });
    writeFileSync(join(dir, "public", "logo.png"), PNG);
    writeFileSync(join(dir, c.file), c.code);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `fixture-${c.name}`, private: true }, null, 2));

    run(dir, "npm", [
      "install", "--no-audit", "--no-fund", "--loglevel=error",
      `next@${c.next}`, `react@${c.react}`, `react-dom@${c.react}`,
      "typescript@5", `@types/react@${c.react}`, `@types/react-dom@${c.react}`, "@types/node@22",
      tarball,
    ]);
    const installed = JSON.parse(readFileSync(join(dir, "node_modules", "next", "package.json"), "utf8")) as { version: string };
    t.diagnostic(`next ${installed.version}`);
    run(dir, join(dir, "node_modules", ".bin", "next"), ["build"]);

    const requests: Array<{ name: string; path: string; ua: string; headers?: Record<string, string> }> = [
      { name: "crawler page", path: "/", ua: CRAWLER_UAS.GPTBot },
      { name: "crawler robots.txt", path: "/robots.txt", ua: CRAWLER_UAS.ClaudeBot },
      { name: "crawler sitemap.xml", path: "/sitemap.xml", ua: CRAWLER_UAS.PerplexityBot },
      { name: "crawler llms.txt", path: "/llms.txt", ua: CRAWLER_UAS["OAI-SearchBot"] },
      { name: "crawler image", path: "/logo.png", ua: CRAWLER_UAS.GPTBot },
      { name: "person from ChatGPT (utm)", path: "/about?utm_source=chatgpt.com", ua: OTHER_UAS.chrome, headers: { "sec-fetch-dest": "document" } },
      { name: "person from ChatGPT (referrer)", path: "/about", ua: OTHER_UAS.safariIphone, headers: { referer: "https://chatgpt.com/", "sec-fetch-dest": "document" } },
      { name: "person", path: "/", ua: OTHER_UAS.firefox },
      { name: "person, robots.txt", path: "/robots.txt", ua: OTHER_UAS.chrome },
    ];

    // Off: the baseline responses, and nothing sent.
    stub.received.length = 0;
    const off = await serve(dir, { ALLSIGHT_DISABLED: "1" });
    const baseline: Snapshot[] = [];
    try {
      for (const r of requests) baseline.push(await snapshot(off.url, r));
    } finally {
      await off.stop();
    }
    await sleep(2500);
    assert.equal(stub.received.length, 0, "ALLSIGHT_DISABLED=1: nothing sent");

    // On: the same responses, and the right events.
    stub.received.length = 0;
    stub.mode = { kind: "ok" };
    const on = await serve(dir, { ALLSIGHT_VERIFY: "1" });
    try {
      for (const [i, r] of requests.entries()) {
        const got = await snapshot(on.url, r);
        assert.deepEqual(got, baseline[i], `${r.name}: the response is the same with the library on`);
        // The image is outside the matcher, so no middleware runs for it at all.
        if (c.wraps && r.path !== "/logo.png") assert.ok(got.headers["x-fixture"], `${r.name}: the wrapped middleware's header survives`);
      }

      const events = await eventsArriving(7, 8000);
      for (const post of stub.received) {
        assert.equal(post.authorization, `Bearer ${KEY}`);
        assert.deepEqual(batchProblems(post.raw), [], "a valid v1 batch");
        assert.equal((post.body as IngestBatch).collector.platform, `next ${c.runtime}`);
      }
      const summary = events.map((e) => `${e.kind} ${e.path}${e.query ? `?${e.query}` : ""} ${e.match}`).sort();
      assert.deepEqual(summary, [
        "ai_referral /about ref:chatgpt.com",
        "ai_referral /about?utm_source=chatgpt.com utm:chatgpt.com",
        "crawler / ua:GPTBot",
        "crawler /llms.txt ua:OAI-SearchBot",
        "crawler /robots.txt ua:ClaudeBot",
        "crawler /sitemap.xml ua:PerplexityBot",
        "test / verify",
      ]);
      for (const e of events.filter((e) => e.kind === "crawler")) {
        assert.ok(e.ip, `${e.path}: crawler IP`);
        assert.equal(e.host, on.url.slice("http://".length));
        assert.equal(e.method, "GET");
        assert.equal("status" in e, false);
      }
      for (const e of events.filter((e) => e.kind === "ai_referral")) assert.equal(e.ip, undefined, "no visitor IP by default");
      t.diagnostic(`events: ${summary.join(" | ")}`);

      // A slow AllSight (5 s) must not slow a crawler's response.
      stub.mode = { kind: "slow", ms: 5000 };
      const started = performance.now();
      const slow = await fetch(`${on.url}/about`, { headers: { "user-agent": CRAWLER_UAS.ClaudeBot } });
      await slow.text();
      const elapsed = performance.now() - started;
      t.diagnostic(`crawler response with AllSight slow: ${elapsed.toFixed(0)} ms`);
      assert.equal(slow.status, 200);
      assert.ok(elapsed < 500, `answered in ${elapsed.toFixed(0)} ms`);
      await sleep(3500); // let that batch time out before the server stops
    } finally {
      stub.mode = { kind: "ok" };
      await on.stop();
    }
  });
}

type Snapshot = { status: number; body: string; headers: Record<string, string> };

/** Status, body and headers, minus the ones that change on every response. */
async function snapshot(base: string, r: { path: string; ua: string; headers?: Record<string, string> }): Promise<Snapshot> {
  const response = await fetch(`${base}${r.path}`, { headers: { "user-agent": r.ua, ...r.headers }, redirect: "manual" });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    if (!["date", "keep-alive", "connection"].includes(name)) headers[name] = value;
  });
  return { status: response.status, body: await response.text(), headers };
}

async function eventsArriving(count: number, ms: number): Promise<IngestEvent[]> {
  const events = () => stub.received.flatMap((post) => (post.body as IngestBatch).events);
  const until = Date.now() + ms;
  while (events().length < count && Date.now() < until) await sleep(100);
  await sleep(500); // anything extra that shouldn't be there
  return events();
}

async function serve(dir: string, extraEnv: Record<string, string>): Promise<{ url: string; stop(): Promise<void> }> {
  const port = await freePort();
  const logFile = join(dir, `next-start-${port}.log`);
  const child = spawn(join(dir, "node_modules", ".bin", "next"), ["start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: dir,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ALLSIGHT_KEY: KEY, ALLSIGHT_ENDPOINT: stub.url, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log: Buffer[] = [];
  child.stdout?.on("data", (part: Buffer) => log.push(part));
  child.stderr?.on("data", (part: Buffer) => log.push(part));
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await kill(child);
    writeFileSync(logFile, Buffer.concat(log));
  };
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      // The first request: with ALLSIGHT_VERIFY=1 it sends the test event.
      const response = await fetch(`${url}/`, { headers: { "user-agent": "allsight-integration-probe" } });
      await response.text();
      return { url, stop };
    } catch {
      if (Date.now() > until || child.exitCode !== null) {
        await stop();
        throw new Error(`next start didn't come up:\n${Buffer.concat(log).toString()}`);
      }
      await sleep(200);
    }
  }
}

function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  });
}

function run(cwd: string, command: string, args: string[]): void {
  try {
    execFileSync(command, args, { cwd, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const failed = error as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`${command} ${args.join(" ")} failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
