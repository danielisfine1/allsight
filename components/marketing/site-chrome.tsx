import Link from "next/link";
import { Star } from "lucide-react";
import { LogoMark } from "@/components/shell/logo";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const SECTIONS = [
  { href: "#platform", label: "Product" },
  { href: "#install", label: "Install" },
  { href: "#agencies", label: "Agencies" },
  { href: "#pricing", label: "Pricing" },
  { href: "#self-host", label: "Self-host" },
];

export function SiteHeader({ repoUrl }: { repoUrl: string | null }) {
  return (
    <header className="border-b bg-background">
      <nav aria-label="Main" className="mx-auto flex max-w-[75rem] flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3">
        <a href="#top" className="flex min-h-11 items-center gap-2.5 text-xl font-semibold tracking-tight text-foreground">
          <LogoMark className="size-7" />
          AllSight
        </a>
        <div className="hidden flex-1 flex-wrap gap-x-6 text-md md:flex">
          {SECTIONS.map((s) => (
            <a key={s.href} href={s.href} className="py-2.5 text-ink-secondary hover:text-foreground">
              {s.label}
            </a>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {repoUrl && (
            <a href={repoUrl} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "hidden h-10 gap-2 px-3.5 sm:inline-flex")}>
              <Star aria-hidden />
              Star on GitHub
            </a>
          )}
          <Link href="/sign-in" className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "h-10 px-3")}>
            Sign in
          </Link>
          <Link href="/sign-up" className={cn(buttonVariants({ size: "lg" }), "h-10 px-4 font-semibold")}>
            Start for free
          </Link>
        </div>
      </nav>
    </header>
  );
}

export function SiteFooter({ repoUrl }: { repoUrl: string | null }) {
  const columns: { title: string; links: { href: string; label: string }[] }[] = [
    {
      title: "Product",
      links: [
        { href: "#platform", label: "Platform" },
        { href: "#install", label: "Install" },
        { href: "#agencies", label: "Agencies" },
        { href: "#pricing", label: "Pricing" },
      ],
    },
    {
      title: "Source",
      links: [
        ...(repoUrl ? [{ href: repoUrl, label: "GitHub" }] : []),
        { href: "#self-host", label: "Self-host" },
        { href: "/docs/bot", label: "AllSightBot" },
      ],
    },
    {
      title: "Account",
      links: [
        { href: "/sign-in", label: "Sign in" },
        { href: "/sign-up", label: "Create an account" },
      ],
    },
  ];
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-[75rem] flex-wrap gap-10 px-6 pt-14 pb-10">
        <div className="flex min-w-0 flex-[2_1_16rem] flex-col gap-3">
          <span className="flex items-center gap-2.5 text-lg font-semibold">
            <LogoMark className="size-6" />
            AllSight
          </span>
          <p className="max-w-[22em] text-base text-muted-foreground">
            AI visibility you can trust and act on. Hosted at allsight.io, or on your own server.
          </p>
        </div>
        {columns.map((col) => (
          <div key={col.title} className="flex min-w-0 flex-[1_1_9rem] flex-col gap-1 text-base">
            <span className="pb-1.5 font-mono text-xs tracking-[0.06em] text-muted-foreground uppercase">{col.title}</span>
            {col.links.map((l) =>
              l.href.startsWith("/") ? (
                <Link key={l.href} href={l.href} className="py-1.5 text-ink-secondary hover:text-foreground">
                  {l.label}
                </Link>
              ) : (
                <a key={l.href} href={l.href} className="py-1.5 text-ink-secondary hover:text-foreground">
                  {l.label}
                </a>
              ),
            )}
          </div>
        ))}
      </div>
      <div className="mx-auto max-w-[75rem] border-t px-6 py-6 text-sm text-muted-foreground">
        © {new Date().getFullYear()} AllSight
      </div>
    </footer>
  );
}
