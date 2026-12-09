"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { createAccessToken, revokeAccessToken, type AccessToken } from "@/lib/access-tokens";
import { ServerError } from "@/lib/server";
import { attempt, fieldErrors, signedIn, type ActionResult } from "./access";

// Personal access tokens for AI assistants (D24): make one (shown once),
// revoke one. Each acts for the signed-in user only.

const tokenForm = z.object({
  name: z.string().trim().min(1, "Name it after where you'll use it, such as “Claude Code on my laptop”.").max(100, "Use 100 characters or fewer."),
  readOnly: z.boolean(),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]),
});

export type TokenForm = z.infer<typeof tokenForm>;

export async function makeToken(form: TokenForm): Promise<ActionResult<{ token: string; accessToken: AccessToken }>> {
  return attempt(async () => {
    const user = await signedIn();
    const parsed = tokenForm.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    try {
      const created = await createAccessToken(user.id, parsed.data);
      refresh();
      return { ok: true, ...created };
    } catch (error) {
      if (error instanceof ServerError && error.code === "limit_reached") return { ok: false, error: "You have 25 live tokens, the most there can be. Revoke one you no longer use, then try again." };
      throw error;
    }
  });
}

export async function revokeToken(tokenId: string): Promise<ActionResult> {
  return attempt(async () => {
    const user = await signedIn();
    try {
      await revokeAccessToken(user.id, tokenId);
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return { ok: false, error: "That token no longer exists." };
      throw error;
    }
    refresh();
    return { ok: true };
  });
}
