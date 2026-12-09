// archive_lines@1 and the FTP client, without a database: combined-format
// lines (and the ways real ones go wrong), the AI filter that never keeps a
// human line, archive names, and a download over plain FTP and explicit FTPS
// from a fake server.

import assert from "node:assert/strict";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { after, describe, test } from "node:test";
import { archiveFiles, archiveLines, CHROME_UA, GPTBOT_UA } from "../testing/ingest.ts";
import { selfSignedCertificate, startFakeFtp, type FakeFtp } from "../testing/ftp-server.ts";
import { connectFtp, FtpError } from "./ftp.ts";
import { archiveFileName, archiveName, formatLine, keepLine, monthStartAt, parseLine, parseTime } from "./parse.ts";

describe("combined log lines", () => {
  test("a line parses into its fields, in UTC", () => {
    const l = parseLine(`20.171.207.12 - - [17/Oct/2026:06:25:11 -0600] "GET /listing/acme?x=1 HTTP/1.1" 200 312 "-" "${GPTBOT_UA}"`)!;
    assert.equal(l.ip, "20.171.207.12");
    assert.equal(l.ts.toISOString(), "2026-10-17T12:25:11.000Z");
    assert.equal(l.offset, "-0600");
    assert.equal(l.method, "GET");
    assert.equal(l.path, "/listing/acme");
    assert.equal(l.query, "x=1");
    assert.equal(l.status, 200);
    assert.equal(l.bytes, 312);
    assert.equal(l.referer, null);
    assert.equal(l.ua, GPTBOT_UA);
  });

  test("escaped quotes, no bytes, absolute targets and trailing fields", () => {
    const l = parseLine(`1.2.3.4 - bob [01/Jan/2026:00:00:00 +0000] "GET http://example.com/a?b HTTP/1.1" 304 - "https://x.test/\\"q\\"" "Agent \\"quoted\\" \\\\ x" "extra" 123`)!;
    assert.equal(l.path, "/a");
    assert.equal(l.query, "b");
    assert.equal(l.bytes, null);
    assert.equal(l.referer, 'https://x.test/"q"');
    assert.equal(l.ua, 'Agent "quoted" \\ x');
    assert.equal(l.user, "bob");
    // and writing it back reads the same
    assert.deepEqual(parseLine(formatLine(l)), { ...l, user: "bob" });
  });

  test("lines that aren't requests don't parse", () => {
    for (const bad of [
      "",
      "garbage",
      `1.2.3.4 - - [17/Oct/2026:06:25:11 -0600] "-" 408 - "-" "-"`,
      `1.2.3.4 - - [17/Oct/2026:06:25:11 -0600] "\\x16\\x03\\x01" 400 226 "-" "-"`,
      `1.2.3.4 - - [32/Foo/2026:06:25:11 -0600] "GET / HTTP/1.1" 200 1 "-" "-"`,
      `1.2.3.4 - - [17/Oct/2026:06:25:11 -0600] "GET / HTTP/1.1" 200 1 "-"`,
      `1.2.3.4 - - [17/Oct/2026:06:25:11 -0600] "OPTIONS * HTTP/1.1" 200 1 "-" "-"`,
    ]) {
      assert.equal(parseLine(bad), null, bad);
    }
    assert.equal(parseTime("17/Oct/2026:06:25:11 +0530")!.ts.toISOString(), "2026-10-17T00:55:11.000Z");
  });

  test("the filter keeps AI crawlers as received, redacts AI referrals, drops everyone else", () => {
    const crawler = `20.171.207.12 - - [17/Oct/2026:06:25:11 -0600] "GET / HTTP/1.1" 200 312 "-" "${GPTBOT_UA}"`;
    const kept = keepLine(crawler);
    assert.ok(kept && kept !== "unparsed");
    assert.equal(kept.kind, "crawler");
    assert.equal(kept.line, crawler);

    const person = `198.51.100.7 - jane [17/Oct/2026:06:25:11 -0600] "GET /a?utm_source=chatgpt.com&email=a%40b.c HTTP/1.1" 200 9 "https://chatgpt.com/c/123" "${CHROME_UA}"`;
    const referral = keepLine(person);
    assert.ok(referral && referral !== "unparsed");
    assert.equal(referral.kind, "ai_referral");
    assert.equal(referral.line, `198.51.100.0 - - [17/Oct/2026:06:25:11 -0600] "GET /a?utm_source=chatgpt.com HTTP/1.1" 200 9 "https://chatgpt.com/" "${CHROME_UA}"`);
    for (const secret of ["198.51.100.7", "jane", "email", "/c/123"]) assert.ok(!referral.line.includes(secret), secret);

    assert.equal(keepLine(`203.0.113.9 - - [17/Oct/2026:06:25:11 -0600] "GET / HTTP/1.1" 200 9 "https://www.google.com/" "${CHROME_UA}"`), null);
    assert.equal(keepLine("nonsense"), "unparsed");
  });

  test("the fixture keeps 13 lines of 17: crawlers and two AI referrals, never the other people", () => {
    const lines = archiveLines();
    const kept = lines.map(keepLine).filter((k) => k && k !== "unparsed");
    assert.equal(kept.length, 13);
    assert.equal(lines.map(keepLine).filter((k) => k === "unparsed").length, 1);
    for (const k of kept) if (k && k !== "unparsed" && k.kind === "ai_referral") assert.match(k.parsed.ip, /\.0$/);
  });

  test("archive names: <host>-ssl_log-<Mon>-<Year>.gz", () => {
    assert.deepEqual(archiveName("www.example.com-ssl_log-Oct-2026.gz"), { host: "www.example.com", month: "2026-10", monthStart: { year: 2026, month: 9 } });
    assert.equal(archiveName("example.com-Oct-2026.gz"), null, "the plain-http log isn't pulled");
    assert.equal(archiveName("example.com.php.error.log"), null);
    assert.equal(archiveFileName("example.com", 2026, 0), "example.com-ssl_log-Jan-2026.gz");
    assert.equal(monthStartAt(2026, 9, "-0600").toISOString(), "2026-10-01T06:00:00.000Z");
    assert.equal(monthStartAt(2026, 12, "+0000").toISOString(), "2027-01-01T00:00:00.000Z");
  });
});

describe("FTP client", () => {
  const files = archiveFiles("example.com", archiveLines());
  const servers: FakeFtp[] = [];
  after(async () => {
    for (const s of servers) await s.close();
  });

  async function readAll(path: string, client: Awaited<ReturnType<typeof connectFtp>>): Promise<string[]> {
    const { stream, done } = await client.download(path);
    const lines: string[] = [];
    for await (const line of createInterface({ input: stream.pipe(createGunzip()), crlfDelay: Infinity })) lines.push(line);
    await done;
    return lines;
  }

  test("plain FTP: sign in, list with MLSD, size, time, download", async () => {
    const server = await startFakeFtp({ user: "logs@example.com", password: "pw-123", files: new Map([["logs", files], [".", new Map()]]) });
    servers.push(server);
    const client = await connectFtp({ host: "127.0.0.1", port: server.port, tls: "none", user: "logs@example.com", password: "pw-123" });
    const listing = await client.list("logs");
    assert.deepEqual(listing.map((e) => e.name).sort(), [...files.keys()].sort());
    const [name, file] = [...files][0]!;
    assert.equal(listing.find((e) => e.name === name)!.size, file.body.length);
    assert.equal(await client.size(`logs/${name}`), file.body.length);
    assert.equal((await client.modifiedAt(`logs/${name}`))!.getTime(), Math.floor(file.modifiedAt.getTime() / 1000) * 1000);
    assert.ok((await readAll(`logs/${name}`, client)).length > 0);
    await assert.rejects(client.download("logs/missing.gz"), (err: unknown) => err instanceof FtpError && err.kind === "not_found");
    await client.close();
    assert.ok(!server.log.some((l) => l.includes("pw-123")), "the server's log masks it; the client never prints it");
  });

  test("without MLSD it lists with NLST", async () => {
    const server = await startFakeFtp({ user: "u", password: "p", files: new Map([[".", files]]), noMlsd: true });
    servers.push(server);
    const client = await connectFtp({ host: "127.0.0.1", port: server.port, tls: "none", user: "u", password: "p" });
    assert.deepEqual((await client.list(".")).map((e) => e.name).sort(), [...files.keys()].sort());
    await client.close();
  });

  test("a wrong password is an auth error", async () => {
    const server = await startFakeFtp({ user: "u", password: "p", files: new Map() });
    servers.push(server);
    await assert.rejects(
      connectFtp({ host: "127.0.0.1", port: server.port, tls: "none", user: "u", password: "wrong" }),
      (err: unknown) => err instanceof FtpError && err.kind === "auth" && !err.message.includes("wrong"),
    );
  });

  const cert = selfSignedCertificate();
  test("explicit FTPS: AUTH TLS, protected data connections; an untrusted certificate is refused", { skip: cert ? false : "openssl isn't installed" }, async () => {
    const server = await startFakeFtp({ user: "u", password: "p", files: new Map([["logs", files]]), tls: cert! });
    servers.push(server);
    await assert.rejects(
      connectFtp({ host: "127.0.0.1", port: server.port, tls: "explicit", user: "u", password: "p" }),
      (err: unknown) => err instanceof FtpError && err.kind === "tls",
    );
    const client = await connectFtp({ host: "127.0.0.1", port: server.port, tls: "explicit", user: "u", password: "p", rejectUnauthorized: false });
    const name = [...files.keys()][0]!;
    assert.ok((await readAll(`logs/${name}`, client)).length > 0);
    assert.ok(server.log.includes("AUTH TLS") && server.log.includes("PROT P"));
    await client.close();
  });

  test("a plain server refuses AUTH TLS: explicit mode fails rather than sending the password in the clear", async () => {
    const server = await startFakeFtp({ user: "u", password: "p", files: new Map() });
    servers.push(server);
    await assert.rejects(connectFtp({ host: "127.0.0.1", port: server.port, tls: "explicit", user: "u", password: "p" }), (err: unknown) => err instanceof FtpError && err.kind === "tls");
    assert.ok(!server.log.some((l) => l.startsWith("PASS")));
  });
});
