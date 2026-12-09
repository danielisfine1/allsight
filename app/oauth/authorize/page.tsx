import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { decideAuthorization } from "@/app/actions/oauth";
import { AuthShell } from "@/components/marketing/auth-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { getSession } from "@/lib/auth";
import { checkAuthorization } from "@/lib/oauth";
import { ServerError } from "@/lib/server";

export const metadata: Metadata = { title: "Connect an app" };

// The OAuth consent screen (server/src/mcp/oauth.ts): an AI assistant
// (claude.ai, Claude Desktop, ChatGPT…) asks to use AllSight as the
// signed-in user. Until the app and its redirect URI check out, errors show
// here and the browser goes nowhere; after that, they go back to the app.
// An app names itself when it registers, so the screen also shows where it
// will send the user back to, which it can't fake.

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, key: string) => (typeof p[key] === "string" ? (p[key] as string) : "");

export default async function AuthorizePage({ searchParams }: PageProps<"/oauth/authorize">) {
  const params = (await searchParams) as Params;
  const session = await getSession();
  if (!session) {
    const query = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
    redirect(`/sign-in?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);
  }

  let checked: Awaited<ReturnType<typeof checkAuthorization>>;
  try {
    checked = await checkAuthorization({ clientId: one(params, "client_id"), redirectUri: one(params, "redirect_uri") || undefined, resource: one(params, "resource") || undefined });
  } catch (error) {
    if (error instanceof ServerError && error.status === 400) return <Problem message={error.message} />;
    throw error;
  }

  // From here, a bad request goes back to the app as an OAuth error.
  const fail = (code: string, description: string) => {
    const back = new URL(checked.redirectUri);
    back.searchParams.set("error", code);
    back.searchParams.set("error_description", description);
    if (one(params, "state")) back.searchParams.set("state", one(params, "state"));
    back.searchParams.set("iss", checked.issuer);
    redirect(back.href);
  };
  if (one(params, "response_type") !== "code") fail("unsupported_response_type", "response_type must be code.");
  if (one(params, "code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(one(params, "code_challenge"))) {
    fail("invalid_request", "A PKCE code_challenge with code_challenge_method S256 is required.");
  }
  if (!checked.resourceOk) fail("invalid_target", "AllSight issues tokens for its own /mcp only.");
  const scopes = one(params, "scope").split(" ").filter(Boolean);
  const unknown = scopes.filter((s) => s !== "read" && s !== "write");
  if (unknown.length) fail("invalid_scope", `AllSight's scopes are read and write, not ${unknown.join(", ")}.`);
  // No scope asked for: the app may have both, and the user chooses.
  const writeAllowed = scopes.length === 0 || scopes.includes("write");

  return (
    <AuthShell>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-lg">Connect {checked.client.name} to AllSight?</CardTitle>
          <CardDescription>
            Signed in as {session.user.email}. It will return you to <span className="font-medium text-foreground">{checked.redirectHost}</span>.
          </CardDescription>
        </CardHeader>
        <form action={decideAuthorization}>
          <CardContent className="flex flex-col gap-4 text-sm">
            <div className="flex flex-col gap-2">
              <p>It will be able to, as you:</p>
              <ul className="list-disc space-y-1 pl-5 text-ink-secondary">
                <li>See every site you can see in AllSight: crawler activity, pages, AI answers and citations, readiness checks and decisions.</li>
                <li>Only what you can see: if your access changes, so does the app&apos;s.</li>
              </ul>
            </div>
            {writeAllowed ? (
              <label className="flex items-start gap-3 rounded-md border p-3">
                <Checkbox name="write" defaultChecked className="mt-0.5" />
                <span>
                  <span className="font-medium">Also let it log decisions</span>
                  <span className="block text-ink-secondary">On sites where your role may change things. Leave this off for a read-only connection.</span>
                </span>
              </label>
            ) : null}
            <p className="flex gap-2 text-ink-secondary">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              Only connect apps you added yourself. You can disconnect it any time from your account page.
            </p>
            <input type="hidden" name="client_id" value={one(params, "client_id")} />
            <input type="hidden" name="redirect_uri" value={checked.redirectUri} />
            <input type="hidden" name="state" value={one(params, "state")} />
            <input type="hidden" name="code_challenge" value={one(params, "code_challenge")} />
            <input type="hidden" name="write_allowed" value={writeAllowed ? "1" : "0"} />
          </CardContent>
          <CardFooter className="mt-4 flex justify-end gap-2">
            <Button type="submit" name="decision" value="deny" variant="outline">
              Cancel
            </Button>
            <Button type="submit" name="decision" value="approve">
              Allow
            </Button>
          </CardFooter>
        </form>
      </Card>
    </AuthShell>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <AuthShell>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-lg">This app can&apos;t connect</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
      </Card>
    </AuthShell>
  );
}
