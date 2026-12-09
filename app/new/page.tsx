import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { OrganizationForm } from "@/components/onboarding/organization-form";
import { LogoMark } from "@/components/shell/logo";
import { getSession } from "@/lib/auth";
import { defaultSitePath, getScope } from "@/lib/data";
import { needsOnboarding } from "@/lib/data/setup";

export const metadata: Metadata = { title: "Create your organization" };

// Onboarding starts here (02 F1, 04 A6): create the organization, then add
// the first website. A user who already has one gets back to it; with demo
// data on (DEMO_DATA=1), the demo tenants are one click away.
export default async function NewOrganizationPage() {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const scope = await getScope(session.user.id);
  const first = defaultSitePath(scope);
  const onboarded = !(await needsOnboarding(session.user.id));
  return (
    <main className="flex flex-1 flex-col items-center gap-6 bg-grid px-4 py-12">
      <p className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <LogoMark className="size-6" />
        AllSight
      </p>
      <ol aria-label="Getting started" className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
        <li className="font-medium text-foreground">1 · Organization</li>
        <li aria-hidden>→</li>
        <li>2 · Website</li>
        <li aria-hidden>→</li>
        <li>3 · Cloudflare</li>
        <li aria-hidden>→</li>
        <li>4 · Brand and prompts</li>
      </ol>
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>Welcome, {session.user.name.split(" ")[0]}. Create your organization</CardTitle>
          <CardDescription>It holds your websites and the people who work on them. About five minutes to the first answers.</CardDescription>
        </CardHeader>
        <CardContent>
          <OrganizationForm />
        </CardContent>
      </Card>
      {first && (
        <p className="text-sm text-muted-foreground">
          {onboarded ? "Not now? " : "Just looking? "}
          <Link href={first} className="text-foreground underline underline-offset-4">
            {onboarded ? "Back to your sites" : "Explore the demo organizations first"}
          </Link>
          .
        </p>
      )}
    </main>
  );
}
