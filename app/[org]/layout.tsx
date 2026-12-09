import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/shell/app-shell";
import { getSession } from "@/lib/auth";
import { getScope, identify } from "@/lib/data";

// Every page under /[org] is signed-in only and sits in the app shell. Each
// page that reads private data still checks the session itself (getSession),
// since a layout doesn't re-run on every navigation.
export default async function OrgLayout({ children, params }: LayoutProps<"/[org]">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  identify(session.user.id, session.user.name);
  const { org } = await params;
  const scope = await getScope(session.user.id);
  if (!scope.organizations.some((o) => o.slug === org)) notFound();
  // The sidebar remembers expanded / collapsed in a cookie (shadcn sidebar).
  const sidebarOpen = (await cookies()).get("sidebar_state")?.value !== "false";

  return (
    <AppShell scope={scope} user={{ name: session.user.name, email: session.user.email }} sidebarOpen={sidebarOpen}>
      {children}
    </AppShell>
  );
}
