import { redirect } from "next/navigation";
import { ComingSoon } from "@/components/coming-soon";
import { getSession } from "@/lib/auth";
import { ORG_SECTIONS } from "./nav";

// Org-level sections that don't exist yet (03 §3.2). Their folders are static
// segments under /[org], so they win over /[org]/[site].

const PURPOSE: Record<string, string> = {
  "new-site": "Add a website in one sitting: domain, brand, competitors, sources and prompts.",
};

export async function OrgSection({ org, section }: { org: string; section: string }) {
  if (!(await getSession())) redirect("/sign-in");
  return <ComingSoon title={ORG_SECTIONS[section]} description={PURPOSE[section]} back={{ label: "Back to the portfolio", href: `/${org}` }} />;
}
