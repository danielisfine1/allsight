import { Info } from "lucide-react";

// A section page's title and its one-line purpose, as a question the page
// answers (05 §2.3), with room for the page's own actions; plus the demo-data
// note on a demo site (DEMO_DATA=1, 09 §2.2).

export function SectionHeader({ title, purpose, actions, children }: { title: React.ReactNode; purpose?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight text-balance">{title}</h1>
        {purpose && <p className="max-w-[72ch] text-sm text-ink-secondary">{purpose}</p>}
        {children}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function DemoDataNote({ host }: { host: string }) {
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground">
      <Info aria-hidden className="size-3.5" />
      Demo data: these numbers are fixtures for review, not measurements of {host}.
    </p>
  );
}
