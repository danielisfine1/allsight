import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/components/settings/roles";
import { EVIDENCE, PROVENANCE } from "@/lib/data/catalog";
import type { EvidenceCode, Provenance, Role } from "@/lib/data/types";

export const metadata: Metadata = { title: "Help" };

// Help: how AllSight works, what every label means, installing and verifying
// the collectors, what "Needs attention" says, questions people ask, and who
// to contact. The labels come from the same catalog the screens use
// (lib/data/catalog.ts), so Help can't drift from them. Public: nothing here
// is private.

const CONTENTS = [
  ["how", "How AllSight works"],
  ["labels", "Where each number comes from"],
  ["words", "The words AllSight uses"],
  ["install-bd", "Install: Brilliant Directories"],
  ["install-next", "Install: Next.js"],
  ["verify", "Verify an installation"],
  ["attention", "What “Needs attention” means"],
  ["evidence", "Decisions and what changed after"],
  ["roles", "Roles"],
  ["faq", "Questions"],
  ["contact", "Contact"],
] as const;

const WORDS: [string, string][] = [
  ["Page", "One address on your site, after AllSight tidies it up: http and https, www and the bare domain, tracking parameters and a trailing slash all count as the same page."],
  ["Crawler", "A program that fetches pages for an AI company. Its purpose is one of: training (building a model), search index (answering later), user fetch (reading a page because someone asked just now) or agent (acting for someone)."],
  ["Platform", "The company behind crawlers and assistants: OpenAI, Anthropic, Perplexity, Google, Microsoft and others."],
  ["Engine", "What AllSight asks your prompts to, through the provider's API: for example “ChatGPT · GPT-6 Luna · web search”."],
  ["Prompt", "A question AllSight asks the engines on a schedule, the way a customer might."],
  ["Run, response", "One time a prompt is asked on one engine, and the answer it gave."],
  ["Mentioned", "Your brand's name appears in an answer."],
  ["Cited", "An answer links to one of your pages as a source."],
  ["AI-referred visit", "A person who arrived on your site from an AI assistant (ChatGPT, Perplexity, Gemini, Copilot…). Not the same as a crawler."],
  ["Decision", "A change you made (or plan to): a robots.txt edit, new content, structured data. Logged with “Log a change”."],
  ["All others", "The rest of a top-N list, added up, so nothing goes missing from a chart."],
];

const ATTENTION: [string, string][] = [
  ["Your website may be blocking AI crawlers", "The collector on your site sees search engines and people from AI assistants, but no AI crawler at all. On Brilliant Directories this is usually the host's AI-crawler throttle, which answers 403 before the page is built, so the widget never sees it. Connect the log archive to measure it; Enhanced Hosting removes the throttle. This one is an inference (estimated), not a count."],
  ["No AI crawler has reached your site yet", "The collector works, but after three days no AI crawler has come. Often nothing is wrong: smaller sites are visited less. Check robots.txt doesn't block them."],
  ["A platform's crawlers were refused N times", "AI crawlers got 401, 402, 403 or 429 answers in the last seven days. If that isn't on purpose (a firewall rule, a rate limit), that platform can't read those pages."],
  ["Pages return errors to AI crawlers", "Pages answered 404 or 5xx to AI crawlers. Broken links in sitemaps and moved pages without redirects are the usual cause."],
  ["Cloudflare access stopped working", "The pasted Cloudflare token was refused. Crawler numbers stop updating until you connect it again; the missing days show as gaps, never zeros."],
  ["Days of Cloudflare history couldn't be pulled", "Part of the 31-day import failed. Those days show as gaps; AllSight retries."],
  ["Prompts can't run / This month's AI budget is used up", "The engine's provider isn't reachable, or the client's monthly cap is spent. Prompts wait until next month or a higher cap (Usage & cost)."],
];

const FAQ: [string, React.ReactNode][] = [
  [
    "Why does a number say “rendered pages only”?",
    "On Brilliant Directories the widget only sees pages PHP builds. What the web server answers by itself (its AI throttle, cached pages, robots.txt, images, redirects) reaches AllSight the next day, through the cPanel log archive, which then replaces that day's widget numbers.",
  ],
  [
    "Why is there a gap instead of zero?",
    "A gap means AllSight couldn't measure that day (not connected yet, a failed pull, the budget reached). Zero means it measured and nothing happened. AllSight never draws one as the other.",
  ],
  [
    "Why don't AI answers match what I see in ChatGPT?",
    "AllSight asks through each provider's API, labelled “via API”. Answers vary from run to run and can differ from the consumer app, so prompt numbers are sampled: shown as k of n runs, with a likely range.",
  ],
  [
    "Some crawler requests aren't counted. Why?",
    "Anyone can claim to be GPTBot. AllSight checks each request against the operator's published IP ranges or reverse DNS; requests that fail are left out of the counts (our own test requests among them).",
  ],
  [
    "Does the collector slow my site down?",
    "No work happens before your page is sent except a quick look at the user agent and referrer. Events go out after the response, with a one-second limit, a cap per minute and a breaker that stops sending if AllSight is down. Humans who didn't come from an AI assistant are never sent.",
  ],
  [
    "What happens to visitors' personal data?",
    "Only AI crawlers and AI-referred visits are sent. A person's IP address is shortened on arrival, their query string is trimmed to utm_ parameters and their referrer to its domain, before anything is stored.",
  ],
  [
    "Can AllSight say my change caused the increase?",
    "No. It shows what changed after a decision and how strong that evidence is (the labels above). Other things happen at the same time: AllSight lists them, and never words a before-and-after as cause.",
  ],
  [
    "How do I use AllSight from Claude or Cursor?",
    <>
      Make a personal access token on your{" "}
      <Link href="/account" className="text-foreground underline underline-offset-4">
        account page
      </Link>
      : it shows the MCP server&apos;s address and the setup for each assistant.
    </>,
  ],
];

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-6 text-lg font-semibold">
      {children}
    </h2>
  );
}

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{children}</pre>;
}

export default async function HelpPage() {
  // SUPPORT_EMAIL is read per request, from the running server's .env, not baked in at build.
  await connection();
  const support = process.env.SUPPORT_EMAIL;
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 md:px-6">
      <div>
        <Link href="/" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft />
          Back to AllSight
        </Link>
      </div>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Help</h1>
        <p className="max-w-[72ch] text-sm text-ink-secondary">How AllSight works, what its labels mean, and how to install and check the collectors. In the app, ⌘K opens search and the ⓘ next to a number explains it.</p>
      </header>
      <div className="grid gap-8 md:grid-cols-[13rem_1fr]">
        <nav aria-label="On this page" className="md:sticky md:top-6 md:self-start">
          <ul className="flex flex-col gap-1 text-sm">
            {CONTENTS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} className="text-muted-foreground hover:text-foreground">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <article className="flex min-w-0 flex-col gap-8 text-sm leading-relaxed [&_p]:max-w-[72ch]">
          <section className="flex flex-col gap-3">
            <H2 id="how">How AllSight works</H2>
            <p>AllSight follows how AI finds a website, in three steps, and shows each one per page:</p>
            <ol className="flex list-decimal flex-col gap-1.5 pl-5">
              <li>
                <strong>Crawled.</strong> Which AI crawlers fetch your pages, and whether they get them. From your own server logs: the collector on your site (the Brilliant Directories widget or <code className="font-mono">@allsight/next</code>), the cPanel log archive, or Cloudflare when your site is behind it.
              </li>
              <li>
                <strong>Mentioned and cited.</strong> Whether AI answers name your brand and link to your pages. AllSight asks your prompts to the engines through their APIs on a schedule and reads every answer.
              </li>
              <li>
                <strong>Referred.</strong> Whether people arrive from AI assistants, and which pages they land on.
              </li>
            </ol>
            <p>When you change something (a robots.txt rule, a new page, structured data), log it as a decision: it appears on every chart it concerns, and AllSight compares what happened before and after, honestly labelled.</p>
            <p>An organization holds clients and their websites. A client&apos;s data never mixes with another&apos;s, and each person sees only the clients they&apos;re given.</p>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="labels">Where each number comes from</H2>
            <p>Every number carries one of five labels, as an icon and a word. When a number mixes sources, it takes the weakest one.</p>
            <dl className="flex flex-col gap-3">
              {(Object.keys(PROVENANCE) as Provenance[]).map((p) => (
                <div key={p} className="flex gap-3">
                  <dt className="flex w-32 shrink-0 items-start gap-1.5 font-medium">
                    <ProvenanceGlyph provenance={p} className="mt-1" />
                    {PROVENANCE[p].label}
                  </dt>
                  <dd className="text-ink-secondary">{PROVENANCE[p].explanation.replace("{source}", "the provider (Cloudflare, GA4…)")}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="words">The words AllSight uses</H2>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[10rem_1fr]">
              {WORDS.map(([term, meaning]) => (
                <div key={term} className="contents">
                  <dt className="font-medium">{term}</dt>
                  <dd className="text-ink-secondary">{meaning}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="install-bd">Install: Brilliant Directories</H2>
            <p>
              One widget, called at the top of the site&apos;s Bootstrap Theme Framework, sends AllSight each request from an AI crawler or from a person sent by an AI assistant, after the visitor has the page. It writes nothing to the site&apos;s database. You need the site&apos;s key and endpoint (the site&apos;s <strong>Setup → Sources → Server logs</strong> page) and BD admin access. Installing it is a change to a live site: plan it, and watch the site for a few minutes afterwards.
            </p>
            <ol className="flex list-decimal flex-col gap-2 pl-5">
              <li>
                Prepare <code className="font-mono">allsight-collector.php</code> outside any repository and set its three values at the top: the key, the endpoint (<code className="font-mono">https://…/v1/events</code>) and <code className="font-mono">ALLSIGHT_ENABLED</code>. Change nothing else.
              </li>
              <li>
                BD admin → <strong>Toolbox → Widget Manager → New Widget</strong>, named exactly <code className="font-mono">allsight-collector</code>. Paste the whole file into the code field and save. (A bare 403 on save is BD&apos;s firewall: see the install guide&apos;s WAF section.)
              </li>
              <li>
                Open the <strong>Bootstrap Theme Framework</strong> widget (copy its code somewhere safe first; if it is only a default widget, Customize makes the site&apos;s own copy, which then stops receiving BD&apos;s updates to it). Add this as line 2, under <code className="font-mono">&lt;?php</code>, with no echo, and save:
                <Code>{`widget("allsight-collector", "", $w["website_id"], $w);`}</Code>
              </li>
              <li>Verify (below). To switch it off at once, set ALLSIGHT_ENABLED to false, or remove the Framework line.</li>
            </ol>
            <p className="text-ink-secondary">
              It sees every page PHP builds, with its status code. It can&apos;t see what the web server answers on its own (the AI-crawler throttle, cached pages, robots.txt, images, redirects): connect the cPanel log archive for those. The full guide, with every setting and the uninstall steps, is <code className="font-mono">collectors/bd/INSTALL.md</code>.
            </p>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="install-next">Install: Next.js</H2>
            <p>
              <code className="font-mono">@allsight/next</code> is one call in <code className="font-mono">proxy.ts</code> (Next 16) or <code className="font-mono">middleware.ts</code> (Next 14 and 15), on the Node.js or edge runtime. Commit the package file into your repository, so your build never depends on AllSight being up:
            </p>
            <Code>{`mkdir -p vendor
curl -fsSL -o vendor/allsight-next-0.1.0.tgz https://<AllSight host>/pkg/allsight-next-0.1.0.tgz
npm install ./vendor/allsight-next-0.1.0.tgz`}</Code>
            <p>Set the two values from the site&apos;s Server logs page:</p>
            <Code>{`ALLSIGHT_KEY=as_live_…
ALLSIGHT_ENDPOINT=https://<AllSight host>`}</Code>
            <p>Then, in Next 16 (in Next 14 and 15 the same code goes in middleware.ts, with the function named middleware):</p>
            <Code>{`// proxy.ts
import type { NextFetchEvent, NextRequest } from "next/server";
import { allsight } from "@allsight/next";

export function proxy(request: NextRequest, event: NextFetchEvent) {
  allsight(request, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\\\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot)$).*)"],
};`}</Code>
            <p className="text-ink-secondary">
              Already have a proxy or middleware? Add <code className="font-mono">allsight(request, event);</code> as its first line, and keep the matcher above (AllSight needs every page, plus robots.txt, sitemap.xml and llms.txt). Write the matcher out in the file: Next reads it without running your code. Turn it off with <code className="font-mono">ALLSIGHT_DISABLED=1</code>. Status codes aren&apos;t sent: the proxy runs before the page is built. Full guide: <code className="font-mono">packages/allsight-next/README.md</code>.
            </p>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="verify">Verify an installation</H2>
            <p>
              On the site&apos;s <strong>Server logs</strong> page, <strong>Verify installation</strong>:
            </p>
            <ul className="flex list-disc flex-col gap-1.5 pl-5">
              <li>
                <strong>Brilliant Directories:</strong> AllSight calls the widget&apos;s status check on your site (curl present, the finish-request function present, AllSight reachable) and asks it to send a test event, then shows it arriving.
              </li>
              <li>
                <strong>Next.js:</strong> start the app once with <code className="font-mono">ALLSIGHT_VERIFY=1</code>; its first request sends a test event, logged as <code className="font-mono">[allsight] verify: test event accepted</code>. Then check the page and unset the variable.
              </li>
            </ul>
            <p className="text-ink-secondary">
              Test events are never counted. The collector then shows as <strong>receiving</strong> (an event in the last two hours), <strong>silent for N hours</strong> or <strong>never seen</strong>. Crawlers come in bursts, so a quiet hour on a small site is normal. To see a real crawler arrive, request a page once with an AI user agent (BD throttles bursts):
            </p>
            <Code>{`curl -A "Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)" "https://your-site.example/?allsight-check=$RANDOM"`}</Code>
            <p className="text-ink-secondary">Your own test requests come from your IP, not OpenAI&apos;s, so they&apos;re marked unverified and left out of the counts. That is the check working.</p>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="attention">What “Needs attention” means</H2>
            <p>The Overview lists problems worth acting on, most serious first, each with the evidence behind it and what to do:</p>
            <dl className="flex flex-col gap-3">
              {ATTENTION.map(([title, meaning]) => (
                <div key={title}>
                  <dt className="font-medium">{title}</dt>
                  <dd className="text-ink-secondary">{meaning}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="evidence">Decisions and what changed after</H2>
            <p>Each decision gets one of these labels for each number it&apos;s expected to move, from weakest to strongest. None of them claims your change caused it.</p>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[16rem_1fr]">
              {(Object.keys(EVIDENCE) as EvidenceCode[]).map((code) => (
                <div key={code} className="contents">
                  <dt className="font-medium">{EVIDENCE[code].label}</dt>
                  <dd className="text-ink-secondary">{EVIDENCE_MEANING[code]}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="roles">Roles</H2>
            <p>Owners and admins invite people from Members, with a role and, for agencies, the clients each person sees.</p>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[8rem_1fr]">
              {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                <div key={r} className="contents">
                  <dt className="font-medium">{ROLE_LABELS[r]}</dt>
                  <dd className="text-ink-secondary">{ROLE_DESCRIPTIONS[r]}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="faq">Questions</H2>
            <dl className="flex flex-col gap-3">
              {FAQ.map(([q, a]) => (
                <div key={q}>
                  <dt className="font-medium">{q}</dt>
                  <dd className="text-ink-secondary">{a}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-3">
            <H2 id="contact">Contact</H2>
            <p>
              {support ? (
                <>
                  Something wrong, or a question this page doesn&apos;t answer? Write to{" "}
                  <a href={`mailto:${support}`} className="text-foreground underline underline-offset-4">
                    {support}
                  </a>{" "}
                  with the site and the page you were on.
                </>
              ) : (
                "Something wrong, or a question this page doesn't answer? Ask the owner or an admin of your organization (Members lists them), or the agency that set AllSight up for you, with the site and the page you were on."
              )}
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}

const EVIDENCE_MEANING: Record<EvidenceCode, string> = {
  insufficient_data: "Too little data before or after to say anything yet.",
  no_detectable_change: "Nothing moved beyond its usual ups and downs.",
  change_confounded: "It moved, but other changes (yours, or outside events) happened in the same window.",
  correlated: "It moved after the decision, and nothing else is known to explain it.",
  supported_by_control: "It moved more on the pages the decision touched than on comparable pages it didn't.",
  randomized: "A controlled test, with pages assigned at random, showed the difference.",
};
