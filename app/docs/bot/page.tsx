import type { Metadata } from "next";
import Link from "next/link";
import { LogoMark } from "@/components/shell/logo";

// The page AllSight's fetcher names in its user agent
// ("Mozilla/5.0 (compatible; AllSightBot/1.0; +<this page>)"), for anyone who
// finds it in their logs: who it is, what it asks for, how often, and how to
// stop it. Public: no session (D21, "our own fetcher identifies itself").

export const metadata: Metadata = { title: "AllSightBot" };

export default function BotPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-12 text-sm leading-6 text-ink-secondary">
      <Link href="/" className="inline-flex items-center gap-2 text-foreground" aria-label="AllSight">
        <LogoMark className="size-6" />
        <span className="font-semibold">AllSight</span>
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">AllSightBot</h1>
      <p>
        AllSightBot is the fetcher of AllSight, a service that shows website owners how AI assistants and their crawlers see their sites. It visits a site only because
        the site&apos;s owner, or the agency working for them, added it to AllSight.
      </p>
      <h2 className="text-md font-medium text-foreground">What it fetches</h2>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <code className="font-mono text-xs">/robots.txt</code>, <code className="font-mono text-xs">/llms.txt</code> and the sitemaps, once a day, to check that they read the way the owner intends.
        </li>
        <li>A handful of sitemap URLs and llms.txt links, to see that they answer.</li>
        <li>The home page and the pages the owner chose to score, as the server sends them; those pages may also be opened once in a headless browser to compare the text with what JavaScript adds.</li>
      </ul>
      <h2 className="text-md font-medium text-foreground">How it behaves</h2>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          It always says who it is: <code className="font-mono text-xs">Mozilla/5.0 (compatible; AllSightBot/1.0; +…/docs/bot)</code>. It never presents itself as an AI crawler or a browser.
        </li>
        <li>One request at a time per site, a few seconds apart; usually about twenty requests a day.</li>
        <li>It reads public pages only: no forms, no logins, no cookies kept. Images, fonts and stylesheets aren&apos;t downloaded.</li>
      </ul>
      <h2 className="text-md font-medium text-foreground">Stopping it</h2>
      <p>
        If you own the site, remove it from AllSight, or ask the agency that added it. AllSightBot isn&apos;t a crawler: it checks files and pages the site&apos;s owner asked
        about, and reads <code className="font-mono text-xs">robots.txt</code> to report on it, so robots.txt rules meant for crawlers don&apos;t stop those checks. It follows no
        links and fetches nothing beyond what is listed above.
      </p>
    </main>
  );
}
