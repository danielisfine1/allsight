import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getScope } from "@/lib/data";
import { finishGa4Connect } from "@/lib/data/traffic";
import { ServerError } from "@/lib/server";

// GET /api/oauth/google/callback: where Google sends the browser back after
// the GA4 consent screen (the one redirect URI registered on AllSight's
// Google OAuth client: <BETTER_AUTH_URL>/api/oauth/google/callback). The
// server takes the state once, exchanges the code and keeps the refresh
// token; this only checks the session and sends the user on: to the site's
// GA4 page with the Google account to pick a property with, back to Google
// once more when a refresh token must be asked for, or to the page with
// why it failed.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return NextResponse.redirect(new URL("/sign-in", url));
  const state = url.searchParams.get("state") ?? "";
  const siteId = state.split(".")[0] ?? "";

  // The GA4 page of the site the round trip was for, if this user can see it.
  let page = "/";
  if (UUID.test(siteId)) {
    for (const org of (await getScope(session.user.id)).organizations) {
      for (const client of org.clients) {
        const site = client.sites.find((s) => s.id === siteId);
        if (site) page = `/${org.slug}/${site.primaryHost}/setup/sources/ga4`;
      }
    }
  }
  const back = (params: Record<string, string>) => NextResponse.redirect(new URL(`${page}?${new URLSearchParams(params)}`, url), 303);

  try {
    const result = await finishGa4Connect(session.user.id, {
      state,
      ...(url.searchParams.get("code") ? { code: url.searchParams.get("code")! } : {}),
      ...(url.searchParams.get("error") ? { error: url.searchParams.get("error")! } : {}),
    });
    if (result.retryUrl) return NextResponse.redirect(result.retryUrl, 303);
    if (result.grantId) return back({ grant: result.grantId });
    return back({ error: (result.error ?? "Google didn't finish the sign-in.").slice(0, 300) });
  } catch (err) {
    if (err instanceof ServerError && err.status < 500) return back({ error: err.message.slice(0, 300) });
    throw err;
  }
}
