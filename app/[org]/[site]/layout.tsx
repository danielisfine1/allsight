import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { findSite, getScope } from "@/lib/data";

// /[org]/[site host]: the site must belong to the org and be visible to this
// user. Pages still check the session themselves. `modal` holds the sheets
// that open over a page from an in-app click (a decision, a response): the
// same URL loads the full page on reload or from a shared link (03 §4.1).
export default async function SiteLayout({ children, modal, params }: LayoutProps<"/[org]/[site]">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org, site } = await params;
  if (!findSite(await getScope(session.user.id), org, decodeURIComponent(site))) notFound();
  return (
    <>
      {children}
      {modal}
    </>
  );
}
