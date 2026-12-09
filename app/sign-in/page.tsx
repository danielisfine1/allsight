import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getSession } from "@/lib/auth";
import { AuthShell } from "@/components/marketing/auth-shell";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const next = (await searchParams).next;
  const back = typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : undefined;
  if (await getSession()) redirect(back ?? "/dashboard");
  return (
    <AuthShell>
      <AuthForm mode="sign-in" next={back} />
    </AuthShell>
  );
}
