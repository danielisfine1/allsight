import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { ROLE_LABELS } from "@/components/settings/roles";
import { AcceptButton, SignUpAndAccept } from "@/components/settings/invite-accept";
import { SignOutButton } from "@/components/sign-out-button";
import { getSession } from "@/lib/auth";
import { getInvitation } from "@/lib/data/admin";
import type { InvitationPreview } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { AuthShell } from "@/components/marketing/auth-shell";

export const metadata: Metadata = { title: "Invitation" };

// Accept an invitation (uiux 04 A3): who invited, the role and the clients it
// covers; then accept (signed in as the invited address), sign in, or create
// the account. Sign-up closed (AUTH_DISABLE_SIGNUP) still opens here for the
// invited address only (lib/invite-gate.ts).

function what(i: InvitationPreview): string {
  if (i.role === "client_viewer") return `see ${i.clients.map((c) => c.name).join(", ")} (read only)`;
  const scope = i.clientScope === "listed" ? ` on ${i.clients.map((c) => c.name).join(", ")}` : "";
  return `join as ${ROLE_LABELS[i.role].toLowerCase()}${scope}`;
}

export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const [invitation, session] = await Promise.all([getInvitation(token), getSession()]);

  let body: React.ReactNode;
  let footer: React.ReactNode = null;
  if (!invitation) {
    body = <p className="text-sm">This invitation link isn&apos;t valid. Check you copied all of it, or ask for a new one.</p>;
  } else if (invitation.status !== "pending") {
    body = (
      <p className="text-sm">
        {invitation.status === "accepted"
          ? "This invitation has already been used."
          : invitation.status === "expired"
            ? `This invitation expired on ${formatDate(invitation.expiresAt.slice(0, 10), { year: true })}.`
            : "This invitation was withdrawn."}{" "}
        {invitation.status !== "accepted" && `Ask ${invitation.invitedBy ?? "whoever invited you"} for a new one.`}
      </p>
    );
    if (invitation.status === "accepted" && session) {
      footer = (
        <Link href={`/${invitation.organization.slug}`} className={buttonVariants()}>
          Go to {invitation.organization.name}
        </Link>
      );
    }
  } else if (session) {
    if (session.user.email.toLowerCase() === invitation.email) {
      footer = <AcceptButton token={token} />;
    } else {
      body = (
        <p className="text-sm">
          You&apos;re signed in as {session.user.email}, but this invitation is for {invitation.email}. Sign out, then open the link again to accept it with that address.
        </p>
      );
      footer = <SignOutButton />;
    }
  } else if (invitation.accountExists) {
    body = <p className="text-sm">There is already an AllSight account for {invitation.email}. Sign in with it to accept.</p>;
    footer = (
      <Link href={`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`} className={buttonVariants({ size: "lg" })}>
        Sign in to accept
      </Link>
    );
  } else {
    body = <SignUpAndAccept token={token} email={invitation.email} />;
  }

  return (
    <AuthShell>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{invitation ? `Join ${invitation.organization.name} on AllSight` : "Invitation"}</CardTitle>
          {invitation && (
            <CardDescription>
              {invitation.invitedBy ?? "Someone"} invited {invitation.email} to {what(invitation)}.
              {invitation.status === "pending" && ` The link works until ${formatDate(invitation.expiresAt.slice(0, 10), { year: true })}.`}
            </CardDescription>
          )}
        </CardHeader>
        {body && <CardContent>{body}</CardContent>}
        {footer && <CardFooter>{footer}</CardFooter>}
      </Card>
    </AuthShell>
  );
}
