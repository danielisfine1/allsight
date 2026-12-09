// A fake FTP server for the archive tests: just enough of cPanel's Pure-FTPd
// to exercise archive/ftp.ts. Plain FTP, or explicit FTPS (AUTH TLS, then
// PROT P data connections) with a throwaway self-signed certificate made by
// the openssl command line. Serves files from a map of directories.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

export type FakeFtp = {
  port: number;
  /** Commands received, passwords masked. */
  log: string[];
  close(): Promise<void>;
};

export type FakeFtpOptions = {
  user: string;
  password: string;
  /** directory ("." for the login's root) → file name → bytes and modification time */
  files: Map<string, Map<string, { body: Buffer; modifiedAt: Date }>>;
  tls?: { key: string; cert: string };
  /** Answer MLSD with 500, so the client falls back to NLST. */
  noMlsd?: boolean;
};

/** A self-signed certificate for 127.0.0.1 and localhost; null when openssl isn't installed. */
export function selfSignedCertificate(): { key: string; cert: string } | null {
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-ftps-"));
  try {
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost", "-keyout", join(dir, "key"), "-out", join(dir, "cert")],
      { stdio: "ignore" },
    );
    return { key: readFileSync(join(dir, "key"), "utf8"), cert: readFileSync(join(dir, "cert"), "utf8") };
  } catch {
    return null;
  }
}

const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);

export async function startFakeFtp(options: FakeFtpOptions): Promise<FakeFtp> {
  const log: string[] = [];
  const sockets = new Set<net.Socket>();
  const context = options.tls ? tls.createSecureContext(options.tls) : null;

  const server = net.createServer((raw) => {
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    let control: net.Socket = raw;
    let authed = false;
    let user = "";
    let protect = false;
    let data: Promise<net.Socket> | null = null;
    let passive: net.Server | null = null;
    let buffer = "";

    const reply = (line: string) => control.write(`${line}\r\n`);

    const openPassive = (): Promise<number> =>
      new Promise((resolve) => {
        passive?.close();
        const srv = net.createServer();
        passive = srv;
        data = new Promise((got) => {
          srv.once("connection", (socket) => {
            sockets.add(socket);
            srv.close();
            got(protect && context ? new tls.TLSSocket(socket, { isServer: true, secureContext: context }) : socket);
          });
        });
        srv.listen(0, "127.0.0.1", () => resolve((srv.address() as net.AddressInfo).port));
      });

    const send = async (body: Buffer) => {
      const pending = data;
      data = null;
      if (!pending) return reply("425 Use EPSV or PASV first");
      reply("150 Opening data connection");
      const socket = await pending;
      socket.end(body, () => {
        socket.destroy();
        reply("226 Transfer complete");
      });
    };

    const resolvePath = (path: string): { dir: string; name: string } => {
      const parts = path.split("/").filter((p) => p && p !== ".");
      const name = parts.pop() ?? "";
      return { dir: parts.length ? parts.join("/") : ".", name };
    };
    const file = (path: string) => {
      const { dir, name } = resolvePath(path);
      return options.files.get(dir)?.get(name);
    };

    const handle = async (line: string) => {
      const space = line.indexOf(" ");
      const command = (space < 0 ? line : line.slice(0, space)).toUpperCase();
      const arg = space < 0 ? "" : line.slice(space + 1);
      log.push(command === "PASS" ? "PASS ****" : line);
      if (command === "AUTH" && arg.toUpperCase() === "TLS" && context) {
        reply("234 AUTH TLS OK");
        raw.removeAllListeners("data");
        control = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
        control.on("data", onData);
        control.on("error", () => raw.destroy());
        return;
      }
      if (command === "AUTH") return reply("502 TLS not available");
      if (command === "PBSZ") return reply("200 PBSZ=0");
      if (command === "PROT") {
        protect = arg.toUpperCase() === "P";
        return reply("200 Data protection level set");
      }
      if (command === "USER") {
        user = arg;
        return reply("331 Password please");
      }
      if (command === "PASS") {
        authed = user === options.user && arg === options.password;
        return reply(authed ? "230 Logged in" : "530 Login authentication failed");
      }
      if (command === "QUIT") {
        reply("221 Bye");
        return control.end();
      }
      if (!authed) return reply("530 Please log in");
      switch (command) {
        case "TYPE":
          return reply("200 TYPE is now 8-bit binary");
        case "EPSV":
          return reply(`229 Extended Passive mode OK (|||${await openPassive()}|)`);
        case "PASV": {
          const port = await openPassive();
          return reply(`227 Entering Passive Mode (127,0,0,1,${Math.floor(port / 256)},${port % 256})`);
        }
        case "MLSD":
        case "NLST": {
          if (command === "MLSD" && options.noMlsd) return reply("500 Unknown command");
          const dir = arg || ".";
          const entries = options.files.get(dir.replace(/\/+$/, "") || ".");
          if (!entries) return reply("550 No such directory");
          const subdirs = [...options.files.keys()].filter((d) => d !== "." && dir === ".");
          const lines =
            command === "MLSD"
              ? [
                  ...subdirs.map((d) => `type=dir;modify=20260101000000; ${d}`),
                  ...[...entries].map(([name, f]) => `type=file;size=${f.body.length};modify=${stamp(f.modifiedAt)}; ${name}`),
                ]
              : [...entries.keys()].map((name) => (dir === "." ? name : `${dir}/${name}`));
          return send(Buffer.from(lines.map((l) => `${l}\r\n`).join("")));
        }
        case "SIZE": {
          const f = file(arg);
          return reply(f ? `213 ${f.body.length}` : "550 No such file");
        }
        case "MDTM": {
          const f = file(arg);
          return reply(f ? `213 ${stamp(f.modifiedAt)}` : "550 No such file");
        }
        case "RETR": {
          const f = file(arg);
          if (!f) {
            data = null;
            return reply("550 No such file");
          }
          return send(f.body);
        }
        default:
          return reply("502 Command not implemented");
      }
    };

    let queue: Promise<unknown> = Promise.resolve();
    function onData(chunk: Buffer) {
      buffer += chunk.toString("utf8");
      let at: number;
      while ((at = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        queue = queue.then(() => handle(line)).catch(() => control.destroy());
      }
    }
    raw.on("data", onData);
    raw.on("error", () => undefined);
    reply("220 Fake FTP server ready");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    log,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
