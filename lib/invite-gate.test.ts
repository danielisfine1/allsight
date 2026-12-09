// The sign-up gate (lib/invite-gate.ts): open sign-up lets anyone in; closed
// sign-up lets in only a pending invitation's own address, with its token.

import assert from "node:assert/strict";
import { test } from "node:test";
import { signUpGate } from "./invite-gate";

const invitations: Record<string, { status: string; email: string }> = {
  good: { status: "pending", email: "ana@example.com" },
  used: { status: "accepted", email: "ana@example.com" },
};
const lookup = async (token: string) => invitations[token] ?? null;

test("open sign-up needs no invitation", async () => {
  assert.equal(await signUpGate({ closed: false, email: "x@example.com", token: null, lookup }), undefined);
});

test("closed sign-up: no token, a bad or used one, or another address is refused", async () => {
  assert.equal((await signUpGate({ closed: true, email: "ana@example.com", token: null, lookup }))?.error, "signup_closed");
  assert.equal((await signUpGate({ closed: true, email: "ana@example.com", token: "nope", lookup }))?.error, "invitation_invalid");
  assert.equal((await signUpGate({ closed: true, email: "ana@example.com", token: "used", lookup }))?.error, "invitation_invalid");
  assert.equal((await signUpGate({ closed: true, email: "bob@example.com", token: "good", lookup }))?.error, "invitation_email");
});

test("closed sign-up: the invited address with its token gets in, whatever its case", async () => {
  assert.equal(await signUpGate({ closed: true, email: " Ana@Example.com", token: "good", lookup }), undefined);
});
