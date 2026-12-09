import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { getSession } from "@/lib/auth";
import { AuthShell } from "@/components/marketing/auth-shell";

export const metadata: Metadata = { title: "Create an account" };

export default async function SignUpPage() {
  if (await getSession()) redirect("/dashboard");
  // AUTH_DISABLE_SIGNUP=1: accounts are made through an invitation's link (app/invite).
  if (process.env.AUTH_DISABLE_SIGNUP === "1") {
    return (
      <AuthShell>
        <Card className="w-full max-w-sm">
          <CardHeader>
            <CardTitle>Sign-up is by invitation</CardTitle>
            <CardDescription>Ask an owner or admin of your organization to invite you from Members: the email they send (or the link they share) lets you create your account.</CardDescription>
          </CardHeader>
          <CardFooter>
            <Link href="/sign-in" className="text-sm underline underline-offset-4">
              Already have an account? Sign in
            </Link>
          </CardFooter>
        </Card>
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <AuthForm mode="sign-up" />
    </AuthShell>
  );
}
