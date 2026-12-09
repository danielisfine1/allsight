// Sign-up when it is closed (AUTH_DISABLE_SIGNUP=1): only the address a
// pending invitation was sent to may create an account, through the
// invitation's link (app/invite/[token]), which passes its token in a header.
// Better Auth asks this before it creates any user (lib/auth.ts,
// user.validateUserInfo); the server checks the token (POST
// /internal/invitations/lookup).

export const INVITE_HEADER = "x-allsight-invite";

export type GateRefusal = { error: string; errorDescription: string };

export async function signUpGate(input: {
  /** AUTH_DISABLE_SIGNUP=1. */
  closed: boolean;
  email: string | undefined;
  token: string | null | undefined;
  lookup: (token: string) => Promise<{ status: string; email: string } | null>;
}): Promise<GateRefusal | undefined> {
  if (!input.closed) return undefined;
  const refusal = { error: "signup_closed", errorDescription: "Sign-up is by invitation only. Ask an owner or admin of your organization to invite you." };
  if (!input.token || !input.email) return refusal;
  const invitation = await input.lookup(input.token);
  if (!invitation || invitation.status !== "pending") {
    return { error: "invitation_invalid", errorDescription: "This invitation can't be used any more. Ask for a new one." };
  }
  if (invitation.email !== input.email.trim().toLowerCase()) {
    return { error: "invitation_email", errorDescription: `This invitation is for ${invitation.email}.` };
  }
  return undefined;
}
