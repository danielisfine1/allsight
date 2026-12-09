"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { approveAuthorization, checkAuthorization, revokeConnectedApp } from "@/lib/oauth";
import { ServerError } from "@/lib/server";
import { attempt, signedIn, type ActionResult } from "./access";

// The OAuth consent screen's answer (app/oauth/authorize) and disconnecting
// a connected app from the account page. Both act for the signed-in user only.

const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/** Approve or deny an app's request, then send the browser back to the app. */
export async function decideAuthorization(form: FormData): Promise<void> {
  const user = await signedIn();
  const clientId = field(form, "client_id");
  // Checked again here: the form's fields came from the browser.
  const checked = await checkAuthorization({ clientId, redirectUri: field(form, "redirect_uri") });
  const back = new URL(checked.redirectUri);
  const state = field(form, "state");
  if (state) back.searchParams.set("state", state);
  back.searchParams.set("iss", checked.issuer);

  if (field(form, "decision") !== "approve") {
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("error_description", "The user didn't allow access.");
    redirect(back.href);
  }
  const { code } = await approveAuthorization(user.id, {
    clientId,
    redirectUri: checked.redirectUri,
    codeChallenge: field(form, "code_challenge"),
    readOnly: field(form, "write") !== "on" || field(form, "write_allowed") !== "1",
  });
  back.searchParams.set("code", code);
  redirect(back.href);
}

export async function disconnectApp(grantId: string): Promise<ActionResult> {
  return attempt(async () => {
    const user = await signedIn();
    try {
      await revokeConnectedApp(user.id, grantId);
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return { ok: false, error: "That app is no longer connected." };
      throw error;
    }
    refresh();
    return { ok: true };
  });
}
