// The vault's envelope encryption, without a database: round trips, the AAD
// binding, tampering, key versions, and that a decrypted secret never prints.
// The database side (the vault table, grants, a whole connection flow that
// never logs its token) is in connections/connections.test.ts and the leak suite.

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { test } from "node:test";
import { log, redact } from "./log.ts";
import { decryptSecret, encryptSecret, parseKeyring, Secret } from "./vault.ts";

const key = () => randomBytes(32).toString("base64");
const ring = parseKeyring(`# test\n1 ${key()}\n`);
const ctx = { clientId: randomUUID(), connectionId: randomUUID(), provider: "cloudflare" };
const token = `cfut_${randomBytes(24).toString("hex")}`;

test("a secret round-trips, with a fresh data key on every write", () => {
  const one = encryptSecret(ctx, { token }, ring);
  const two = encryptSecret(ctx, { token }, ring);
  assert.equal(one.kekVersion, 1);
  assert.equal(one.wrappedDek.length, 60);
  assert.notDeepEqual(one.wrappedDek, two.wrappedDek);
  assert.notDeepEqual(one.ciphertext, two.ciphertext);
  assert.ok(!one.ciphertext.toString("latin1").includes(token));
  assert.equal(decryptSecret(ctx, one, ring).reveal().token, token);
  assert.equal(decryptSecret(ctx, two, ring).reveal().token, token);
});

test("a ciphertext only opens for its own client, connection, provider and key version", () => {
  const sealed = encryptSecret(ctx, { token }, ring);
  for (const other of [
    { ...ctx, clientId: randomUUID() },
    { ...ctx, connectionId: randomUUID() },
    { ...ctx, provider: "ga4" },
  ]) {
    assert.throws(() => decryptSecret(other, sealed, ring), /doesn't decrypt/);
  }
  // The same bytes claimed as another key version: wrong key, and the AAD differs.
  const rotated = parseKeyring(`1 ${key()}\n2 ${key()}\n`);
  assert.throws(() => decryptSecret(ctx, { ...sealed, kekVersion: 2 }, rotated), /doesn't decrypt/);
  assert.throws(() => decryptSecret(ctx, { ...sealed, kekVersion: 3 }, rotated), /isn't in the key file/);
});

test("any changed byte fails authentication", () => {
  const sealed = encryptSecret(ctx, { token }, ring);
  for (const field of ["wrappedDek", "ciphertext"] as const) {
    const bytes = Buffer.from(sealed[field]);
    bytes[bytes.length - 1]! ^= 1;
    assert.throws(() => decryptSecret(ctx, { ...sealed, [field]: bytes }, ring), /doesn't decrypt/);
  }
});

test("the highest key version encrypts; older ones still decrypt", () => {
  const v1 = key();
  const old = parseKeyring(`1 ${v1}\n`);
  const sealed = encryptSecret(ctx, { token }, old);
  const rotated = parseKeyring(`1 ${v1}\n2 ${key()}\n`);
  assert.equal(rotated.current.version, 2);
  assert.equal(encryptSecret(ctx, { token }, rotated).kekVersion, 2);
  assert.equal(decryptSecret(ctx, sealed, rotated).reveal().token, token);
});

test("a key file with a bad line or no keys is refused", () => {
  assert.throws(() => parseKeyring("1 not-base64!\n"), /line 1/);
  assert.throws(() => parseKeyring(`1 ${randomBytes(16).toString("base64")}\n`), /line 1/);
  assert.throws(() => parseKeyring("# only a comment\n"), /no keys/);
});

test("a decrypted secret never prints, and the logger scrubs its value anywhere", () => {
  const secret = decryptSecret(ctx, encryptSecret(ctx, { token }, ring), ring);
  assert.ok(secret instanceof Secret);
  for (const shown of [String(secret), JSON.stringify({ secret }), inspect(secret), inspect({ nested: { secret } })]) {
    assert.ok(!shown.includes(token), shown);
  }
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => lines.push(args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" "));
  try {
    log.error(`calling Cloudflare with ${token}`, new Error(`rejected ${token}`), { authorization: `Bearer ${token}`, nested: { token } });
  } finally {
    console.error = original;
  }
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes(token), lines[0]);
  assert.match(lines[0]!, /\[secret\]/);
  assert.deepEqual(redact({ Authorization: "x", api_key: "y", other: "z" }), { Authorization: "[redacted]", api_key: "[redacted]", other: "z" });
});
