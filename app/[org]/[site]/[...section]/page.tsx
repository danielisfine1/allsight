import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ComingSoon } from "@/components/coming-soon";
import { SITE_SECTIONS } from "@/components/shell/nav";
import { getSession } from "@/lib/auth";

// The site's sections that don't exist yet (03 §4 sitemap). A real
// app/[org]/[site]/crawlers/page.tsx takes precedence over this catch-all.

const PURPOSE: Record<string, string> = {
  crawlers: "Which AI crawlers visit, which pages they fetch, and whether they succeed.",
  pages: "Every URL's AI profile: crawls, citations and AI-referred visits, page by page.",
  answers: "Your prompts, how each engine answers them, and which pages they cite.",
  readiness: "Whether AI crawlers can read the site the way you intend.",
  decisions: "The changes you made, and what moved after each one.",
  explorer: "Any metric by any dimension, down to the rows behind it.",
  setup: "The setup checklist, data sources, tracking tag and server logs.",
};

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/[...section]">): Promise<Metadata> {
  const { section } = await params;
  return { title: SITE_SECTIONS[section[0]] ?? "Not found" };
}

export default async function SectionPage({ params }: PageProps<"/[org]/[site]/[...section]">) {
  if (!(await getSession())) redirect("/sign-in");
  const { org, site, section } = await params;
  const name = SITE_SECTIONS[section[0]];
  if (!name) notFound();
  return <ComingSoon title={name} description={PURPOSE[section[0]]} back={{ label: "Back to the Overview", href: `/${org}/${decodeURIComponent(site)}` }} />;
}
