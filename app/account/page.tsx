import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { AccessTokens } from "@/components/account/access-tokens";
import { ConnectedApps } from "@/components/account/connected-apps";
import { buttonVariants } from "@/components/ui/button";
import { listAccessTokens, mcpUrl } from "@/lib/access-tokens";
import { getSession } from "@/lib/auth";
import { listConnectedApps } from "@/lib/oauth";

export const metadata: Metadata = { title: "Account" };

// The signed-in user's account. Today: personal access tokens for AI
// assistants (D24): apps connected by OAuth and personal access tokens. Profile, security, preferences and sessions come later.
export default async function AccountPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const [{ accessTokens }, { grants }] = await Promise.all([listAccessTokens(session.user.id), listConnectedApps(session.user.id)]);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 md:px-6">
      <div>
        <Link href="/" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft />
          Back to AllSight
        </Link>
      </div>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Your account</h1>
        <p className="text-sm text-ink-secondary">Signed in as {session.user.email}.</p>
      </header>
      <section aria-labelledby="assistants" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="assistants" className="text-lg font-semibold">
            AI assistants
          </h2>
          <p className="max-w-[72ch] text-sm text-ink-secondary">
            Claude, ChatGPT, Claude Code and Cursor can read your sites&apos; crawler activity, pages, AI answers and decisions, and log decisions, through AllSight&apos;s MCP server: connect
            an app by signing in, or use a personal access token. Either sees exactly what you see here, with every number&apos;s provenance; disconnect or revoke it any time.
          </p>
        </div>
        <ConnectedApps apps={grants} mcpUrl={mcpUrl()} />
        <AccessTokens tokens={accessTokens} mcpUrl={mcpUrl()} />
      </section>
    </main>
  );
}
