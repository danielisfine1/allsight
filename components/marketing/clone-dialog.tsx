"use client";

import { useEffect, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

// "Before you rebuild our entire platform with AI" (D29): shown once per
// browser session, after the visitor scrolls past the hero. Rendered only
// when the repository is public (ALLSIGHT_REPO_URL).

const SEEN_KEY = "allsight-clone-popup";
const SCROLL_PX = 900;

const ABOUT_TO_BUILD = [
  "A crawler registry that can tell GPTBot from someone pretending to be GPTBot",
  "Row-level security on every table, forced, plus a test that fails the day you forget one",
  "Three processes, a job queue and a vault for your Cloudflare tokens",
  "A URL normalizer nobody is ever allowed to edit",
];

function seen(): boolean {
  try {
    return window.sessionStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function markSeen() {
  try {
    window.sessionStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Private windows can refuse storage: the pop-up may come back next visit, which is fine.
  }
}

export function CloneDialog({ repoUrl }: { repoUrl: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (seen()) return;
    function onScroll() {
      if (window.scrollY < SCROLL_PX) return;
      markSeen();
      setOpen(true);
      window.removeEventListener("scroll", onScroll);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    // A page that loads already scrolled (back button, a #pricing link) counts too.
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        overlayClassName="bg-black/70"
        className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto rounded-2xl border border-border-strong bg-card p-8 text-md ring-0 sm:max-w-[40rem]"
      >
        <span className="self-start rounded-full border border-status-warning/40 px-3 py-0.5 font-mono text-xs tracking-[0.08em] text-status-warning uppercase">
          Hold on. Put the prompt down.
        </span>
        <DialogTitle className="pr-9 font-mono text-md leading-normal font-medium tracking-[0.04em] text-muted-foreground uppercase">
          Before you rebuild our entire platform with AI:
        </DialogTitle>
        <p className="text-[clamp(2rem,6vw,2.875rem)] leading-[1.02] font-semibold tracking-[-0.04em]">
          You don&apos;t need to.
          <br />
          <span className="text-accent-brand">It&apos;s already free.</span>
        </p>
        <DialogDescription className="text-md text-ink-secondary">
          Our source code is right here. Take it, run it, change it, rename every variable if it makes you feel something. Use it
          for yourself or for your business, free, forever. The one thing you can&apos;t do is sell it back to people as a hosted
          service. That part&apos;s our job.
        </DialogDescription>
        <div className="flex flex-col gap-2 rounded-xl border bg-background px-4.5 py-4">
          <span className="font-mono text-xs text-muted-foreground">What you were about to ask an AI for:</span>
          <ul className="flex list-disc flex-col gap-1 pl-4.5 text-base text-ink-secondary">
            {ABOUT_TO_BUILD.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 font-mono text-sm text-muted-foreground">
          <span>
            Tokens saved: <span className="text-foreground">millions, probably</span>
          </span>
          <span>
            Weekends saved: <span className="text-foreground">several</span>
          </span>
          <span>
            Arguments with your AI about Postgres: <span className="text-foreground">all of them</span>
          </span>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <a href={repoUrl} className={cn(buttonVariants({ size: "lg" }), "h-12 px-5 text-md font-semibold")}>
            Give me the code
          </a>
          <a href="#pricing" onClick={() => setOpen(false)} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-12 px-5 text-md")}>
            I&apos;d rather pay you to run it
          </a>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="min-h-11 self-start text-base text-muted-foreground underline underline-offset-[3px] hover:text-foreground"
        >
          I was just scrolling, relax
        </button>
        <p className="border-t pt-3.5 text-sm text-muted-foreground">
          The fine print, kept short: it&apos;s the Functional Source License. Two years after each release, that release becomes
          Apache 2.0, and then you can even sell it. We&apos;ll have shipped something new by then.
        </p>
      </DialogContent>
    </Dialog>
  );
}
