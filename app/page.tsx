import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { defaultSitePath, getScope } from "@/lib/data";
import { needsOnboarding } from "@/lib/data/setup";

// "/" sends a signed-in user to their site (03 §4: last org / site; "last"
// isn't stored yet), or into onboarding when they have no organization yet,
// and everyone else to sign in. The product has no home page of its own:
// allsight.io's is a separate site (allsight-site), so the business stays out
// of the product.
export default async function Home() {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  if (await needsOnboarding(session.user.id)) redirect("/new");
  redirect(defaultSitePath(await getScope(session.user.id)) ?? "/new");
}
