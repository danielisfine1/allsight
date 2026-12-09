import Link from "next/link";
import { Bot, Braces, FilePen, FilePlus, Flag, Link as LinkIcon, Map, Megaphone, Route, ShieldBan, Wrench, type LucideIcon } from "lucide-react";
import { DECISION_CATEGORIES, METRICS, PLATFORMS } from "@/lib/data/catalog";
import type { Decision, DecisionCategory, DecisionDetail, DetectedChange } from "@/lib/data/types";
import { formatCount, formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

// The parts of a decision page that don't depend on the evidence: the header
// (category, status, when, who) and what was changed (07 §4.2 part 1).

export const CATEGORY_ICONS: Record<DecisionCategory, LucideIcon> = {
  crawler_access: Bot,
  edge_permissions: ShieldBan,
  structured_data: Braces,
  new_content: FilePlus,
  content_update: FilePen,
  technical_seo: Wrench,
  internal_linking: LinkIcon,
  sitemap: Map,
  migration: Route,
  off_site: Megaphone,
  other: Flag,
};

const STATUS: Record<Decision["status"], string> = { planned: "Planned", done: "Done", reverted: "Reverted" };

export function StatusPill({ status }: { status: Decision["status"] }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full border px-2 text-xs",
        status === "planned" && "border-dashed text-muted-foreground",
        status === "reverted" && "text-muted-foreground line-through decoration-1",
      )}
    >
      {STATUS[status]}
    </span>
  );
}

export function whenText(d: { occurredAt: string; endAt?: string }, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(d.occurredAt));
  const end = d.endAt ? new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(d.endAt)) : null;
  return `${formatDate(day, { year: true })} ${formatTime(d.occurredAt, timezone)}${end ? ` until ${formatDate(end, { year: true })}` : ""} (${timezone.replace("_", " ")})`;
}

export function DecisionMeta({ decision: d, timezone }: { decision: Decision; timezone: string }) {
  const Icon = CATEGORY_ICONS[d.category];
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-accent-brand text-card">
          <Icon className="size-3" strokeWidth={2.25} />
        </span>
        {DECISION_CATEGORIES[d.category]}
        <StatusPill status={d.status} />
      </p>
      <p className="text-sm text-muted-foreground">
        {whenText(d, timezone)} · {d.source === "auto_detected"
          ? `Detected robots.txt change, confirmed by ${d.createdBy}`
          : d.source === "integration_action"
            ? `Applied through Cloudflare by ${d.createdBy}`
            : `Logged by ${d.createdBy}`}
      </p>
    </div>
  );
}

export function expectedSentence(d: Decision): string | null {
  if (!d.expected) return null;
  const scope = d.affects.urls.length ? ` of ${d.affects.urls.join(", ")}` : d.affects.platforms.length ? ` from ${d.affects.platforms.map((p) => PLATFORMS[p].name).join(", ")}` : "";
  const dir = d.expected.direction === "up" ? "rise" : d.expected.direction === "down" ? "fall" : "stay the same";
  return `Expect ${METRICS[d.expected.metric].label}${scope} to ${dir} within ${d.expected.horizonDays} days.`;
}

export function ScopeChips({ decision: d, siteBase, promptText }: { decision: Decision; siteBase: string; promptText: (id: string) => string }) {
  const empty = !d.affects.urls.length && !d.affects.platforms.length && !d.affects.prompts.length;
  return (
    <ul aria-label="Affects" className="flex flex-wrap gap-1.5">
      {empty && <li className="rounded-md border bg-muted/50 px-2 py-0.5 text-xs">Whole site</li>}
      {d.affects.urls.map((u) => (
        <li key={u}>
          <Link href={u.endsWith("/") ? `${siteBase}/pages?folder=${encodeURIComponent(u)}` : `${siteBase}/pages?url=${encodeURIComponent(u)}`} className="inline-flex rounded-md border bg-muted/50 px-2 py-0.5 text-xs hover:bg-muted">
            {u}
          </Link>
        </li>
      ))}
      {d.affects.platforms.map((p) => (
        <li key={p} className="rounded-md border bg-muted/50 px-2 py-0.5 text-xs">
          {PLATFORMS[p].name}
        </li>
      ))}
      {d.affects.prompts.map((id) => (
        <li key={id}>
          <Link href={`${siteBase}/answers/prompts?prompt=${id}`} className="inline-flex rounded-md border bg-muted/50 px-2 py-0.5 text-xs hover:bg-muted">
            “{promptText(id)}”
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Before → after per page on one axis, sorted by change (07 §4.2, the dataviz dumbbell). */
export function Dumbbell({ pages, siteBase }: { pages: DecisionDetail["affectedPages"]; siteBase: string }) {
  const max = Math.max(1, ...pages.flatMap((p) => [p.before, p.after]));
  const W = 220;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Crawler requests per affected page, before and after</caption>
      <thead className="text-left text-xs text-muted-foreground">
        <tr>
          <th scope="col" className="py-1.5 pr-3 font-medium">Page</th>
          <th scope="col" className="py-1.5 pr-3 font-medium">Before → after</th>
          <th scope="col" className="py-1.5 text-right font-medium">Change</th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {pages.map((p) => {
          const x1 = (p.before / max) * (W - 8) + 4;
          const x2 = (p.after / max) * (W - 8) + 4;
          const change = p.before ? (p.after - p.before) / p.before : null;
          return (
            <tr key={p.pageId}>
              <th scope="row" className="max-w-56 py-1.5 pr-3 text-left font-normal">
                <Link href={`${siteBase}/pages/${p.pageId}`} className="block truncate hover:underline hover:underline-offset-4">
                  {p.path}
                </Link>
              </th>
              <td className="py-1.5 pr-3">
                <svg role="img" aria-label={`${formatCount(p.before)} before, ${formatCount(p.after)} after`} width={W} height={14} className="overflow-visible">
                  <line x1={x1} x2={x2} y1={7} y2={7} stroke="var(--chart-axis)" strokeWidth={2} />
                  <circle cx={x1} cy={7} r={4} fill="var(--card)" stroke="var(--muted-foreground)" strokeWidth={1.5} />
                  <circle cx={x2} cy={7} r={4} fill="var(--foreground)" />
                </svg>
              </td>
              <td className="py-1.5 text-right text-xs tabular-nums">
                {formatCount(p.before)} → {formatCount(p.after)}
                {change !== null && <span className="ml-1 text-muted-foreground">({change >= 0 ? "+" : "−"}{Math.abs(Math.round(change * 100))} %)</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function DiffView({ change }: { change: DetectedChange }) {
  return (
    <pre className="overflow-x-auto rounded-md border bg-muted/40 py-2 font-mono text-xs leading-5">
      {change.diff.map((line) => (
        <div key={`${line.op}${line.line}`} className={cn("flex gap-3 px-3", line.op === "+" ? "bg-status-good/10" : "bg-status-critical/10")}>
          <span aria-hidden className="w-4 text-muted-foreground">
            {line.op}
          </span>
          <span className="w-6 text-right text-muted-foreground">{line.line}</span>
          <span>
            <span className="sr-only">{line.op === "+" ? "Added" : "Removed"} line {line.line}: </span>
            {line.text || " "}
          </span>
        </div>
      ))}
    </pre>
  );
}
