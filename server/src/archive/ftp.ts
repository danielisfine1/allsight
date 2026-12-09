// A small FTP client: just what the cPanel archive pull needs (RFC 959,
// RFC 4217 for TLS, RFC 2428 EPSV, RFC 3659 MLSD / SIZE / MDTM), on node:net
// and node:tls, instead of a dependency.
//
//   connect    greeting; AUTH TLS (explicit, the default) or TLS from the
//              start (implicit); PBSZ 0 + PROT P so data connections are
//              encrypted too; USER / PASS; TYPE I
//   list       MLSD (names, sizes, modification times), else NLST
//   download   EPSV (else PASV), then RETR, as a stream. The data connection
//              always goes to the control connection's address, whatever
//              PASV says (no FTP bounce, no NAT surprises), and reuses its
//              TLS session, which most servers require.
//
// Certificates are checked against the host name (cPanel's FTP serves the
// server's own certificate: use the server's name, e.g.
// dirapp79.directorysecure.com, if the site's name doesn't match).
// Every command and reply has a timeout; a password never appears in an
// error or a log line.

import net from "node:net";
import { PassThrough, type Readable } from "node:stream";
import tls from "node:tls";

export type FtpTls = "explicit" | "implicit" | "none";

export type FtpOptions = {
  host: string;
  port: number;
  tls: FtpTls;
  user: string;
  password: string;
  timeoutMs?: number;
  /** Tests against a self-signed certificate only. */
  rejectUnauthorized?: boolean;
};

export type FtpErrorKind = "auth" | "network" | "tls" | "not_found" | "protocol";

export class FtpError extends Error {
  kind: FtpErrorKind;
  code: number | null;
  constructor(kind: FtpErrorKind, message: string, code: number | null = null) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

export type FtpEntry = { name: string; type: "file" | "dir" | "other"; size: number | null; modifiedAt: Date | null };

export type FtpClient = {
  list(directory: string): Promise<FtpEntry[]>;
  size(path: string): Promise<number | null>;
  modifiedAt(path: string): Promise<Date | null>;
  /** The file's bytes as a stream; `done` settles when the server confirms the transfer. */
  download(path: string): Promise<{ stream: Readable; done: Promise<void> }>;
  close(): Promise<void>;
};

type Reply = { code: number; text: string };

/** Splits the control connection's bytes into replies, multi-line ones joined. */
class ReplyReader {
  #buffer = "";
  #lines: string[] = [];
  #replies: Reply[] = [];
  #waiting: Array<{ resolve: (r: Reply) => void; reject: (e: Error) => void }> = [];
  #failed: Error | null = null;

  push(chunk: string) {
    this.#buffer += chunk;
    let at: number;
    while ((at = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, at).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(at + 1);
      this.#lines.push(line);
      const first = this.#lines[0]!;
      const code = /^(\d{3})([ -])/.exec(first);
      if (!code) {
        this.#lines = [];
        continue;
      }
      // A reply ends at a line that starts with the same code and a space.
      if (code[2] === " " || (this.#lines.length > 1 && line.startsWith(`${code[1]} `))) {
        this.#deliver({ code: Number(code[1]), text: this.#lines.join("\n") });
        this.#lines = [];
      }
    }
  }

  #deliver(reply: Reply) {
    const next = this.#waiting.shift();
    if (next) next.resolve(reply);
    else this.#replies.push(reply);
  }

  fail(err: Error) {
    this.#failed ??= err;
    for (const w of this.#waiting.splice(0)) w.reject(err);
  }

  next(timeoutMs: number): Promise<Reply> {
    const ready = this.#replies.shift();
    if (ready) return Promise.resolve(ready);
    if (this.#failed) return Promise.reject(this.#failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting = this.#waiting.filter((w) => w.resolve !== done);
        reject(new FtpError("network", "The FTP server stopped answering."));
      }, timeoutMs);
      const done = (r: Reply) => {
        clearTimeout(timer);
        resolve(r);
      };
      this.#waiting.push({
        resolve: done,
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }
}

function socketError(err: Error & { code?: string }): FtpError {
  if (err instanceof FtpError) return err;
  if (/certificate|self.signed|altnames|SSL|TLS/i.test(`${err.code ?? ""} ${err.message}`)) {
    return new FtpError("tls", `TLS failed: ${err.message}`);
  }
  return new FtpError("network", `Can't reach the FTP server: ${err.code ?? err.message}`);
}

type SocketOptions = {
  host: string;
  port: number;
  /** TLS from the first byte (implicit FTPS, and every protected data connection). */
  secure: boolean;
  /** An open plain socket to wrap in TLS (explicit FTPS, after AUTH TLS). */
  upgrade?: net.Socket;
  /** The certificate's expected name: always the server's name, even when connecting to its address. */
  servername: string;
  session?: Buffer;
  rejectUnauthorized: boolean;
  timeoutMs: number;
};

function connectSocket(o: SocketOptions): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const tlsOptions = { servername: net.isIP(o.servername) ? undefined : o.servername, rejectUnauthorized: o.rejectUnauthorized };
    const socket = o.upgrade
      ? tls.connect({ ...tlsOptions, socket: o.upgrade })
      : o.secure
        ? tls.connect({ ...tlsOptions, host: o.host, port: o.port, session: o.session })
        : net.connect({ host: o.host, port: o.port });
    const timer = setTimeout(() => socket.destroy(new FtpError("network", "Timed out connecting to the FTP server.")), o.timeoutMs);
    const onError = (err: Error) => {
      clearTimeout(timer);
      reject(socketError(err));
    };
    socket.once("error", onError);
    socket.once(socket instanceof tls.TLSSocket ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", onError);
      resolve(socket);
    });
  });
}

const safeArg = (value: string) => {
  if (/[\r\n]/.test(value)) throw new FtpError("protocol", "A path can't contain line breaks.");
  return value;
};

export async function connectFtp(options: FtpOptions): Promise<FtpClient> {
  const timeout = options.timeoutMs ?? 20_000;
  const base = { servername: options.host, rejectUnauthorized: options.rejectUnauthorized ?? true, timeoutMs: timeout };
  const reader = new ReplyReader();
  let control = await connectSocket({ ...base, host: options.host, port: options.port, secure: options.tls === "implicit" });
  let session: Buffer | undefined;

  const attach = (socket: net.Socket) => {
    socket.on("data", (chunk: Buffer) => reader.push(chunk.toString("utf8")));
    socket.on("error", (err) => reader.fail(socketError(err)));
    socket.on("close", () => reader.fail(new FtpError("network", "The FTP server closed the connection.")));
    if (socket instanceof tls.TLSSocket) socket.on("session", (s: Buffer) => (session = s));
  };
  attach(control);

  const send = async (command: string): Promise<Reply> => {
    control.write(`${command}\r\n`);
    return reader.next(timeout);
  };
  const expect = (reply: Reply, ok: number[], what: string, kind: FtpErrorKind = "protocol") => {
    if (!ok.includes(reply.code)) {
      const k = reply.code === 530 ? "auth" : reply.code === 550 ? "not_found" : kind;
      throw new FtpError(k, `${what}: the server said ${reply.text.split("\n").at(-1)}`, reply.code);
    }
    return reply;
  };

  try {
    expect(await reader.next(timeout), [220], "Connecting");
    if (options.tls === "explicit") {
      expect(await send("AUTH TLS"), [234], "Starting TLS", "tls");
      // The plain socket now carries TLS: stop reading it as text, wrap it.
      for (const event of ["data", "close", "error"]) control.removeAllListeners(event);
      control = await connectSocket({ ...base, host: options.host, port: options.port, secure: true, upgrade: control });
      attach(control);
    }
    if (options.tls !== "none") {
      expect(await send("PBSZ 0"), [200], "PBSZ");
      expect(await send("PROT P"), [200], "PROT P");
    }
    const user = expect(await send(`USER ${safeArg(options.user)}`), [230, 331], "Signing in", "auth");
    if (user.code === 331) {
      const pass = await send(`PASS ${safeArg(options.password)}`);
      if (pass.code !== 230) throw new FtpError("auth", "The FTP server refused the user name or password.", pass.code);
    }
    expect(await send("TYPE I"), [200], "Binary mode");
  } catch (err) {
    control.destroy();
    throw err;
  }

  const dataHost = control.remoteAddress ?? options.host;

  async function openData(): Promise<net.Socket> {
    let port: number | null = null;
    const epsv = await send("EPSV");
    if (epsv.code === 229) port = Number(/\(\|\|\|(\d+)\|\)/.exec(epsv.text)?.[1] ?? NaN);
    else {
      const pasv = expect(await send("PASV"), [227], "Passive mode");
      const n = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(pasv.text);
      if (n) port = Number(n[5]) * 256 + Number(n[6]);
    }
    if (!port || !Number.isInteger(port) || port < 1 || port > 65535) throw new FtpError("protocol", "The server gave no data port.");
    const secure = options.tls !== "none";
    // Reusing the control connection's TLS session: most servers refuse a data connection that doesn't.
    const reuse = secure ? (session ?? (control as tls.TLSSocket).getSession()) : undefined;
    return connectSocket({ ...base, host: dataHost, port, secure, session: reuse });
  }

  async function transfer(command: string): Promise<{ stream: Readable; done: Promise<void> }> {
    const data = await openData();
    const start = await send(command);
    if (start.code !== 150 && start.code !== 125) {
      data.destroy();
      expect(start, [150, 125], command.split(" ")[0]!);
    }
    const stream = new PassThrough();
    data.pipe(stream);
    data.on("error", (err) => stream.destroy(socketError(err)));
    const done = new Promise<void>((resolve, reject) => {
      data.once("close", () => {
        reader.next(timeout).then((end) => (end.code === 226 || end.code === 250 ? resolve() : reject(new FtpError("protocol", `Transfer: ${end.text}`, end.code))), reject);
      });
    });
    done.catch(() => {});
    return { stream, done };
  }

  async function text(command: string): Promise<string> {
    const { stream, done } = await transfer(command);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    await done;
    return Buffer.concat(chunks).toString("utf8");
  }

  return {
    async list(directory) {
      const dir = safeArg(directory);
      try {
        const body = await text(`MLSD ${dir}`);
        return body
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const space = line.indexOf(" ");
            const facts = Object.fromEntries(
              line
                .slice(0, space)
                .split(";")
                .filter(Boolean)
                .map((f) => f.split("=") as [string, string])
                .map(([k, v]) => [k.toLowerCase(), v]),
            );
            const type: FtpEntry["type"] = facts.type === "file" ? "file" : facts.type === "dir" ? "dir" : "other";
            return { name: line.slice(space + 1), type, size: facts.size ? Number(facts.size) : null, modifiedAt: mdtm(facts.modify) };
          });
      } catch (err) {
        if (!(err instanceof FtpError) || ![500, 501, 502, 504].includes(err.code ?? 0)) throw err;
      }
      const names = await text(`NLST ${dir}`);
      return names
        .split(/\r?\n/)
        .filter(Boolean)
        .map((n) => ({ name: n.split("/").at(-1)!, type: "file" as const, size: null, modifiedAt: null }));
    },
    async size(path) {
      const reply = await send(`SIZE ${safeArg(path)}`);
      return reply.code === 213 ? Number(reply.text.slice(4).trim()) : null;
    },
    async modifiedAt(path) {
      const reply = await send(`MDTM ${safeArg(path)}`);
      return reply.code === 213 ? mdtm(reply.text.slice(4).trim()) : null;
    },
    download: (path) => transfer(`RETR ${safeArg(path)}`),
    async close() {
      try {
        control.write("QUIT\r\n");
        await reader.next(2_000).catch(() => undefined);
      } finally {
        control.destroy();
      }
    },
  };
}

/** An MDTM / MLSD time, YYYYMMDDHHMMSS[.sss] in UTC. */
function mdtm(value: string | undefined): Date | null {
  const m = value ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(value) : null;
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : null;
}
