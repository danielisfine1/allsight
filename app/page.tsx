import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { AuthShell } from "@/components/marketing/auth-shell";
import { LandingPage } from "@/components/marketing/landing-page";
import { getSession } from "@/lib/auth";
import { defaultSitePath, getScope } from "@/lib/data";
import { needsOnboarding } from "@/lib/data/setup";
import { isHostedEdition, publicRepoUrl } from "@/lib/hosted";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: { absolute: "AllSight · See what AI sees" },
  description:
    "AllSight shows which AI crawlers fetch your pages, how often ChatGPT, Claude and Perplexity mention you, and the visits they send. Host it yourself, or use allsight.io.",
};

// "/" sends a signed-in user to their site (03 §4: last org / site; "last"
// isn't stored yet), or into onboarding when they have no organization yet.
// Signed out, allsight.io shows its product page (D29); a self-hosted copy
// shows a plain way in, with no prices.
export default async function Home() {
  const session = await getSession();
  if (session && (await needsOnboarding(session.user.id))) redirect("/new");
  if (session) redirect(defaultSitePath(await getScope(session.user.id)) ?? "/new");

  if (isHostedEdition()) return <LandingPage repoUrl={publicRepoUrl()} />;

  return (
    <AuthShell>
      <div className="flex max-w-xl flex-col items-center gap-6 text-center">
        <h1 className="text-balance text-[clamp(2.5rem,7vw,4rem)] leading-none font-semibold tracking-[-0.045em]">
          See what AI sees.
          <br />
          <span className="text-accent-brand">Fix what it misses.</span>
        </h1>
        <p className="text-lg text-ink-secondary">AI visibility you can trust and act on.</p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/sign-in" className={cn(buttonVariants({ size: "lg" }), "h-11 px-6 text-md font-semibold")}>
            Sign in
          </Link>
          <Link href="/sign-up" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-6 text-md")}>
            Create an account
          </Link>
        </div>
      </div>
    </AuthShell>
  );
}
