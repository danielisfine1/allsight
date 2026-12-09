"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  Bot,
  Braces,
  CircleHelp,
  FilePen,
  FilePlus,
  Flag,
  Globe,
  Link as LinkIcon,
  Map,
  Megaphone,
  Pencil,
  Plus,
  Route,
  ShieldBan,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLogDecision } from "@/components/decisions/log-decision";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import type { IsoDate } from "@/lib/dates";
import { DECISION_CATEGORIES, GAP_REASONS, PLATFORMS, SOURCES } from "@/lib/data/catalog";
import type { Annotation, DecisionCategory } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// The rail under every time chart (07 §3): one marker per decision, detected
// change, external event or prompt edit, and a segment per data gap. Markers
// are real buttons placed with the chart engine's own x scale, so they line up
// with the plot. One tab stop (APG toolbar): ← → Home End move, Enter opens
// the decision sheet, n logs a change at the focused marker's date. Hovering
// the empty rail shows a ghost "+" to log a change at that date; keyboard
// users have the chart toolbar's "Log a change" (07 §2.1, §3.2).
// Only what the user did wears the accent; what the world or system did is grey.

export type RailAnnotation = Annotation & { relevant: boolean };

const CATEGORY_ICONS: Record<DecisionCategory, LucideIcon> = {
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

const TYPE_LABELS: Record<Annotation["type"], string> = {
  decision: "Decision",
  auto_change: "Detected change",
  external: "External event",
  data_gap: "Data gap",
  prompt_edit: "Prompt edit",
};

const CLUSTER_PX = 20;

type Item =
  | { kind: "marker"; x: number; anns: RailAnnotation[] }
  | { kind: "gap"; x: number; x2: number; anns: RailAnnotation[] };

const TYPE_ICONS: Record<Exclude<Annotation["type"], "decision" | "data_gap">, LucideIcon> = {
  auto_change: CircleHelp,
  external: Globe,
  prompt_edit: Pencil,
};

function AnnotationIcon({ annotation: a, className, strokeWidth }: { annotation: Annotation; className?: string; strokeWidth?: number }) {
  if (a.type === "data_gap") return null;
  const Icon = a.type === "decision" ? CATEGORY_ICONS[a.category ?? "other"] : TYPE_ICONS[a.type];
  return <Icon className={className} strokeWidth={strokeWidth} />;
}

function when(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(at));
}

function day(at: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(at));
}

function accessibleName(a: Annotation): string {
  if (a.type === "data_gap") return `Data gap from ${day(a.at)} to ${day(a.endAt ?? a.at)}: ${a.title}`;
  return `${TYPE_LABELS[a.type]}: ${a.title}. ${day(a.at)}.`;
}

export function DecisionRail({
  annotations,
  xOf,
  dateAt,
  timezone,
  hrefFor,
  onActive,
}: {
  annotations: RailAnnotation[];
  /** Pixel x for a timestamp, from the chart's scale; null until the chart has laid out. */
  xOf: ((at: string) => number) | null;
  /** The date under a pixel x (the inverse of xOf). */
  dateAt?: ((x: number) => IsoDate) | null;
  timezone: string;
  hrefFor: (a: Annotation) => string | null;
  onActive: (a: Annotation | null) => void;
}) {
  const [focusIndex, setFocusIndex] = useState(0);
  const [ghost, setGhost] = useState<number | null>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const router = useRouter();
  const log = useLogDecision();
  if (!xOf) return <div className="h-7" aria-hidden />;

  const items: Item[] = [];
  for (const a of annotations.filter((x) => x.type === "data_gap")) {
    items.push({ kind: "gap", x: xOf(a.at), x2: xOf(a.endAt ?? a.at), anns: [a] });
  }
  for (const a of annotations.filter((x) => x.type !== "data_gap")) {
    const x = xOf(a.at);
    const last = items.findLast((i) => i.kind === "marker");
    if (last && Math.abs(x - last.x) < CLUSTER_PX) last.anns.push(a);
    else items.push({ kind: "marker", x, anns: [a] });
  }
  items.sort((p, q) => p.x - q.x);
  if (!items.length && !log) return <div className="h-7" aria-hidden />;

  const current = Math.min(focusIndex, Math.max(0, items.length - 1));
  const canLog = !!(log && dateAt);

  function onMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    if (!canLog) return;
    const target = event.target as HTMLElement;
    // No ghost over a marker or the end button: those have their own actions.
    if (target.closest("[data-rail-item]")) return setGhost(null);
    const rect = event.currentTarget.getBoundingClientRect();
    setGhost(event.clientX - rect.left);
  }

  function move(to: number) {
    const next = (to + items.length) % items.length;
    setFocusIndex(next);
    refs.current[next]?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const keys: Record<string, number> = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: items.length - 1 };
    if (event.key in keys && items.length) {
      event.preventDefault();
      move(keys[event.key]);
    }
    if ((event.key === "n" || event.key === "+") && log && items[current]) {
      event.preventDefault();
      log.open({ date: items[current].anns[0].at.slice(0, 10) });
    }
  }

  return (
    <div
      role="toolbar"
      aria-label="Annotations on this chart"
      aria-orientation="horizontal"
      className="relative h-7"
      onKeyDown={onKeyDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setGhost(null)}
    >
      <div aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-border" />
      {canLog && ghost !== null && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          title={`Log a change on ${day(dateAt!(ghost))}`}
          onClick={() => log!.open({ date: dateAt!(ghost) })}
          className="absolute top-1/2 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-dashed border-accent-brand bg-card text-accent-brand opacity-80 hover:opacity-100"
          style={{ left: ghost }}
        >
          <Plus className="size-3" strokeWidth={2.25} />
        </button>
      )}
      {items.map((item, index) => {
        const first = item.anns[0];
        const userMade = item.anns.some((a) => a.type === "decision");
        const relevant = item.anns.some((a) => a.relevant);
        const common = {
          ref: (el: HTMLButtonElement | null) => {
            refs.current[index] = el;
          },
          tabIndex: index === current ? 0 : -1,
          onFocus: () => {
            setFocusIndex(index);
            onActive(first);
          },
          onBlur: () => onActive(null),
          onMouseEnter: () => onActive(first),
          onMouseLeave: () => onActive(null),
        };
        const label = item.anns.length > 1 ? `${item.anns.length} annotations, ${day(first.at)} to ${day(item.anns.at(-1)!.at)}` : accessibleName(first);

        const href = item.anns.length === 1 ? hrefFor(first) : null;
        return (
          <Popover
            key={`${item.kind}-${first.id}`}
            open={openIndex === index}
            onOpenChange={(open) => setOpenIndex((current) => (open ? index : current === index ? null : current))}
          >
            {item.kind === "gap" ? (
              <PopoverTrigger
                {...common}
                data-rail-item
                openOnHover
                delay={120}
                aria-label={label}
                className="absolute top-1/2 h-3 -translate-y-1/2 rounded-[2px] border border-chart-context/60 bg-[repeating-linear-gradient(135deg,var(--chart-context)_0_1.5px,transparent_1.5px_5px)] opacity-80"
                style={{ left: item.x, width: Math.max(8, item.x2 - item.x) }}
              />
            ) : (
              <PopoverTrigger
                {...common}
                data-rail-item
                openOnHover
                delay={120}
                aria-label={href ? `${label} Opens the decision.` : label}
                onClick={(event) => {
                  // A single decision or detected change opens its sheet; clusters and events keep their card.
                  if (!href) return;
                  event.preventDefault();
                  setOpenIndex(null);
                  router.push(href, { scroll: false });
                }}
                className={cn(
                  "absolute top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full",
                  !relevant && "opacity-40",
                )}
                style={{ left: item.x }}
              >
                <MarkerFace anns={item.anns} userMade={userMade} />
              </PopoverTrigger>
            )}
            <PopoverContent side="bottom" className="w-80 gap-3">
              {item.anns.map((a) => (
                <AnnotationCard key={a.id} annotation={a} timezone={timezone} href={hrefFor(a)} />
              ))}
            </PopoverContent>
          </Popover>
        );
      })}
    </div>
  );
}

function MarkerFace({ anns, userMade }: { anns: RailAnnotation[]; userMade: boolean }) {
  if (anns.length > 1) {
    return (
      <span
        className={cn(
          "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[0.625rem] font-semibold tabular-nums",
          userMade ? "bg-accent-brand text-card" : "bg-chart-context text-card",
        )}
      >
        {anns.length}
      </span>
    );
  }
  const a = anns[0];
  if (a.type === "decision") {
    return (
      <span className="flex size-[18px] items-center justify-center rounded-full bg-accent-brand text-card ring-2 ring-card">
        <AnnotationIcon annotation={a} className="size-2.5" strokeWidth={2.25} />
      </span>
    );
  }
  if (a.type === "auto_change") {
    return (
      <span className="flex size-[18px] items-center justify-center rounded-full border border-dashed border-muted-foreground bg-card text-muted-foreground">
        <AnnotationIcon annotation={a} className="size-2.5" strokeWidth={2} />
      </span>
    );
  }
  return (
    <span className="flex size-4 items-center justify-center rounded-full bg-muted text-muted-foreground ring-2 ring-card">
      <AnnotationIcon annotation={a} className="size-2.5" strokeWidth={2} />
    </span>
  );
}

function AnnotationCard({ annotation: a, timezone, href }: { annotation: RailAnnotation; timezone: string; href: string | null }) {
  const scope = [...a.affects.urls, ...a.affects.platforms.map((p) => PLATFORMS[p].name)].join(", ");
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <AnnotationIcon annotation={a} className="size-3.5" strokeWidth={1.75} />
        {TYPE_LABELS[a.type]}
        {a.category && ` · ${DECISION_CATEGORIES[a.category]}`}
        {a.status === "to_review" && " · To review"}
      </p>
      <p className="font-medium">{a.title}</p>
      <p className="text-xs text-muted-foreground">
        {a.type === "data_gap"
          ? `${day(a.at)} – ${day(a.endAt ?? a.at)} · ${a.gap ? `${SOURCES[a.gap.source].label}: ${GAP_REASONS[a.gap.reason].toLowerCase()}` : ""}`
          : `${when(a.at, timezone)}${a.createdBy ? ` · ${a.createdBy}` : ""}`}
      </p>
      {scope && <p className="text-xs text-muted-foreground">Affects: {scope}</p>}
      {a.impact && <EvidenceBadge evidence={a.impact.evidence} />}
      {!a.relevant && a.type !== "data_gap" && <p className="text-xs text-muted-foreground">Not about this metric or filter: shown faint.</p>}
      {href && (
        <Link href={href} className="text-sm font-medium text-foreground underline underline-offset-4">
          {a.type === "auto_change" ? "Review this change" : "Open decision"}
        </Link>
      )}
    </div>
  );
}
