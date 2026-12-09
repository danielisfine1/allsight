// The server's logger: console, with secrets taken out (05 §1.1, Logging).
//
//   - Values under keys that name credentials (authorization, token,
//     api_key, refresh_token, cookie, …) print as [redacted].
//   - Any value the vault has decrypted in this process is scrubbed from
//     every string, error messages and stacks included, in case one slips
//     into a message.
// Workers and jobs log through this; the HTTP layer's own messages carry no
// request bodies.

import { inspect } from "node:util";

const SECRET_KEY = /^(authorization|cookie|set-cookie|password|secret|client_secret|token|api_?key|access_token|refresh_token|x-internal-token)$/i;

const secrets = new Set<string>();

/** Remembers a decrypted value, so the logger scrubs it from anything it prints. */
export function registerSecret(value: string) {
  // Short strings would scrub ordinary words; credentials are long.
  if (value.length >= 8) secrets.add(value);
}

function scrub(text: string): string {
  let out = text;
  for (const secret of secrets) if (out.includes(secret)) out = out.replaceAll(secret, "[secret]");
  return out;
}

/** A copy that is safe to print: credential keys redacted, known secrets scrubbed. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrub(value);
  if (value instanceof Error) {
    const copy = new Error(scrub(value.message));
    copy.name = value.name;
    copy.stack = value.stack ? scrub(value.stack) : undefined;
    return copy;
  }
  if (!value || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (Symbol.for("nodejs.util.inspect.custom") in value) return scrub(inspect(value));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
  );
}

export const log = {
  info: (...args: unknown[]) => console.log(...args.map((a) => redact(a))),
  warn: (...args: unknown[]) => console.warn(...args.map((a) => redact(a))),
  error: (...args: unknown[]) => console.error(...args.map((a) => redact(a))),
};
