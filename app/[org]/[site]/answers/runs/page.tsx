import { redirect } from "next/navigation";

// Runs live under their prompts: the breadcrumb's "Runs" goes back to the list.
export default async function RunsPage({ params }: PageProps<"/[org]/[site]/answers/runs">) {
  const { org, site } = await params;
  redirect(`/${org}/${site}/answers/prompts`);
}
