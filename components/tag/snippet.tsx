"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TagMode } from "@/lib/data/types";

// The tag's one line, and where it goes on each platform (02 F6 step 1):
// HTML <head>, Google Tag Manager, WordPress, Brilliant Directories, Shopify,
// Webflow, Next.js. Then the optional extras: key events and the visitor's
// opt-out link for the site's privacy page.

function CopyButton({ value, label }: { value: string; label: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => toast.success(`${label} copied.`),
          () => toast.error("Couldn't copy: select it and copy by hand."),
        )
      }
    >
      <Copy />
      Copy
    </Button>
  );
}

function Code({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col gap-2">
      <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre">{value}</pre>
      <CopyButton value={value} label={label} />
    </div>
  );
}

export function TagSnippet({ tagId, scriptUrl, mode }: { tagId: string; scriptUrl: string; mode: TagMode }) {
  const consent = mode === "consent" ? ' data-consent="required"' : "";
  const html = `<script defer src="${scriptUrl}" data-tag="${tagId}"${consent}></script>`;
  const next = `import Script from "next/script";\n\n// app/layout.tsx, inside <body>\n<Script src="${scriptUrl}" data-tag="${tagId}"${consent} strategy="afterInteractive" />`;
  const platforms: Array<{ id: string; label: string; where: React.ReactNode; code: string }> = [
    { id: "html", label: "HTML", where: <>Paste it into the <code className="font-mono">&lt;head&gt;</code> of every page: usually the site template&apos;s header.</>, code: html },
    {
      id: "gtm",
      label: "Google Tag Manager",
      where: <>Tags → New → Custom HTML: paste it, trigger <span className="font-medium">Initialization – All Pages</span>, then Submit and publish.</>,
      code: html,
    },
    { id: "wordpress", label: "WordPress", where: <>With a header-code plugin (for example WPCode: Code Snippets → Header &amp; Footer → Header), paste it and save.</>, code: html },
    {
      id: "bd",
      label: "Brilliant Directories",
      where: <>Admin → Design Settings → Custom CSS / HTML → <span className="font-medium">Additional HEAD Code</span>: paste it at the end, then save.</>,
      code: html,
    },
    { id: "shopify", label: "Shopify", where: <>Online Store → Themes → ⋯ → Edit code → <code className="font-mono">layout/theme.liquid</code>: paste it just before <code className="font-mono">&lt;/head&gt;</code>.</>, code: html },
    { id: "webflow", label: "Webflow", where: <>Site settings → Custom code → Head code: paste it, save, then publish the site.</>, code: html },
    { id: "next", label: "Next.js / React", where: <>In the root layout. Page changes inside the app are counted too.</>, code: next },
  ];
  const events = `<!-- A click on a marked element -->\n<a href="/book" data-allsight-event="book_demo">Book a demo</a>\n\n<!-- Or from your own code (this stub goes before the tag, once) -->\n<script>window.allsight=window.allsight||function(){(window.allsight.q=window.allsight.q||[]).push(arguments)};</script>\n<script>allsight("event", "signup");</script>`;
  const optOut = `<a href="#" onclick="allsight('optout'); alert('Your visits are no longer counted.'); return false;">Don't count my visits</a>`;

  return (
    <div className="flex flex-col gap-4">
      <Tabs defaultValue="html">
        <TabsList aria-label="Where the site is built" className="h-auto flex-wrap">
          {platforms.map((p) => (
            <TabsTrigger key={p.id} value={p.id}>
              {p.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {platforms.map((p) => (
          <TabsContent key={p.id} value={p.id} className="flex flex-col gap-2 pt-2">
            <p className="text-sm text-ink-secondary">{p.where}</p>
            <Code value={p.code} label="The snippet" />
          </TabsContent>
        ))}
      </Tabs>
      <details className="flex flex-col gap-2 text-sm">
        <summary className="cursor-pointer font-medium">Key events (optional)</summary>
        <p className="pt-2 text-ink-secondary">
          Mark what counts as a result (a booking, a sign-up, a call). AllSight counts it only in visits an AI assistant sent. Names: letters, digits, <code className="font-mono">_ . -</code>, up to 40.
        </p>
        <Code value={events} label="The key event examples" />
      </details>
      <details className="flex flex-col gap-2 text-sm">
        <summary className="cursor-pointer font-medium">An opt-out link for the privacy page</summary>
        <p className="pt-2 text-ink-secondary">
          A visitor who clicks it is never counted on this browser (the one thing the tag stores, because they asked). Browsers sending Global Privacy Control are never counted either.
        </p>
        <Code value={optOut} label="The opt-out link" />
      </details>
    </div>
  );
}
