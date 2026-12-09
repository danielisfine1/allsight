import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";

// Answers opens on its Prompts tab (03 §4), keeping the site context.
export default async function AnswersPage({ params, searchParams }: PageProps<"/[org]/[site]/answers">) {
  if (!(await getSession())) redirect("/sign-in");
  const { org, site } = await params;
  const query = new URLSearchParams(Object.entries(await searchParams).flatMap(([k, v]) => [v ?? []].flat().map((x) => [k, x]))).toString();
  redirect(`/${org}/${site}/answers/prompts${query ? `?${query}` : ""}`);
}
