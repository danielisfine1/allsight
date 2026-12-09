"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

// The home page's install snippets, one tab per collector. The code is the
// real setup (packages/allsight-next/README.md, collectors/bd/INSTALL.md,
// tag/src/tag.js, the Cloudflare setup page), trimmed to what fits.

const K = ({ children }: { children: React.ReactNode }) => <span className="text-chart-7">{children}</span>;
const S = ({ children }: { children: React.ReactNode }) => <span className="text-chart-4">{children}</span>;
const F = ({ children }: { children: React.ReactNode }) => <span className="text-accent-brand">{children}</span>;
const C = ({ children }: { children: React.ReactNode }) => <span className="text-muted-foreground">{children}</span>;

const TABS: { value: string; label: string; file: string; note: string; code: React.ReactNode }[] = [
  {
    value: "next",
    label: "Next.js",
    file: "proxy.ts",
    note: "Next.js 14 to 16",
    code: (
      <>
        <K>import</K> type {"{ NextFetchEvent, NextRequest }"} <K>from</K> <S>&quot;next/server&quot;</S>;{"\n"}
        <K>import</K> {"{ allsight }"} <K>from</K> <S>&quot;@allsight/next&quot;</S>;{"\n\n"}
        <K>export function</K> <F>proxy</F>(request: NextRequest, event: NextFetchEvent) {"{"}
        {"\n  "}allsight(request, event);{"\n"}
        {"}"}
        {"\n\n"}
        <C># .env</C>
        {"\n"}ALLSIGHT_KEY=as_live_…{"\n"}ALLSIGHT_ENDPOINT=https://allsight.io
      </>
    ),
  },
  {
    value: "bd",
    label: "Brilliant Directories",
    file: "Widget Manager",
    note: "Brilliant Directories",
    code: (
      <>
        <C>{'// 1. New widget "allsight-collector": paste the file, then set'}</C>
        {"\n"}define(<S>&apos;ALLSIGHT_KEY&apos;</S>, <S>&apos;as_live_…&apos;</S>);{"\n"}
        define(<S>&apos;ALLSIGHT_ENDPOINT&apos;</S>, <S>&apos;https://allsight.io/v1/events&apos;</S>);{"\n\n"}
        <C>{"// 2. Bootstrap Theme Framework, as line 2"}</C>
        {"\n"}
        <F>widget</F>(<S>&quot;allsight-collector&quot;</S>, <S>&quot;&quot;</S>, $w[<S>&quot;website_id&quot;</S>], $w);
      </>
    ),
  },
  {
    value: "tag",
    label: "Any website",
    file: "index.html",
    note: "any website",
    code: (
      <>
        <C>{"<!-- in every page's <head> -->"}</C>
        {"\n"}&lt;<K>script</K> defer{"\n  "}src=<S>&quot;https://allsight.io/v1/tag.js&quot;</S>
        {"\n  "}data-tag=<S>&quot;as_tag_…&quot;</S>&gt;&lt;/<K>script</K>&gt;{"\n\n"}
        <C>{"<!-- 2.3 KB gzipped, cookieless, with a consent mode -->"}</C>
      </>
    ),
  },
  {
    value: "cloudflare",
    label: "Cloudflare",
    file: "Cloudflare API token",
    note: "no code on your site",
    code: (
      <>
        <C># Cloudflare API token permissions</C>
        {"\n"}Zone · Analytics · <F>Read</F>
        {"\n"}Zone · Zone      · <F>Read</F>
        {"\n"}Zone · WAF       · <S>Edit</S>   <C># only to allow or block</C>
        {"\n\n"}
        <C># Paste it in Setup → Sources → Cloudflare.</C>
        {"\n"}
        <C># 31 days of history arrive on the first day.</C>
      </>
    ),
  },
];

export function InstallTabs() {
  return (
    // Always dark, like a terminal, whatever the page's theme.
    <div className="dark flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border-strong bg-background text-foreground">
      <Tabs defaultValue="next" className="gap-0">
        <TabsList variant="line" className="h-auto w-full justify-start gap-1 rounded-none border-b bg-card px-3">
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="h-12 flex-none px-3 text-base">
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {TABS.map((t) => (
          <TabsContent key={t.value} value={t.value} className="flex flex-col">
            <div className="flex justify-between gap-3 border-b px-4.5 py-2.5 font-mono text-xs text-muted-foreground">
              <span>{t.file}</span>
              <span>{t.note}</span>
            </div>
            <pre className="min-h-64 overflow-x-auto px-4.5 pt-5 pb-6 font-mono text-[0.84rem] leading-[1.75] text-foreground">
              <code>{t.code}</code>
            </pre>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
