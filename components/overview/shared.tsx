import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PLATFORMS, SOURCES, platformColor } from "@/lib/data/catalog";
import type { Filter, PlatformId, Series, SourceId } from "@/lib/data/types";
import { FILTER_DIMENSIONS } from "@/lib/data/catalog";
import { cn } from "@/lib/utils";
import type { ChartSeries } from "@/components/charts/model";

// Small pieces the Overview blocks share.

export function platformOf(series: Series): PlatformId | "rest" | null {
  if ("__rest__" in series.key) return "rest";
  return "platform" in series.key && series.key.platform ? series.key.platform : null;
}

/** How a source is named next to a number: the owner for reported data ("GA4"), the feed otherwise. */
export function sourceName(source: SourceId): string {
  return SOURCES[source].owner ?? SOURCES[source].label;
}

export function toChartSeries(series: Series[]): ChartSeries[] {
  return series.map((s) => {
    const platform = platformOf(s);
    const restCount = "__rest__" in s.key ? s.key.count : 0;
    return {
      id: platform ?? s.metric,
      label: platform === "rest" ? `All others (${restCount})` : platform ? PLATFORMS[platform].name : s.metric,
      color: platform ? platformColor(platform) : "var(--foreground)",
      provenance: s.provenance,
      source: sourceName(s.source),
      qualifiers: s.qualifiers,
      points: s.points,
      // A comparison entirely before history has no points: no legend entry, no column.
      compare: s.compare?.points.length ? s.compare.points : undefined,
      gaps: s.gaps,
    };
  });
}

export function describeFilters(filters: Filter[]): string {
  return filters
    .map((f) => `${FILTER_DIMENSIONS[f.dim].label} ${f.op === "in" ? "is" : "is not"} ${f.values.map((v) => (f.dim === "platform" && v in PLATFORMS ? PLATFORMS[v as PlatformId].name : v)).join(" or ")}`)
    .join(" and ");
}

export function UnsupportedNote({ dims }: { dims: Series["unsupportedFilters"] }) {
  if (!dims.length) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Not filtered by {dims.map((d) => FILTER_DIMENSIONS[d].label.toLowerCase()).join(" or ")}: this source doesn&apos;t record it.
    </p>
  );
}

export function Section({
  title,
  description,
  action,
  children,
  className,
  id,
}: {
  title: string;
  description?: React.ReactNode;
  action?: { label: string; href: string };
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id ?? title}-title`} className={cn("flex flex-col gap-3 rounded-lg border bg-card p-4", className)}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <div className="flex flex-col gap-0.5">
          <h2 id={`${id ?? title}-title`} className="text-md font-medium">
            {title}
          </h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        {action && <SeeAll {...action} />}
      </header>
      {children}
    </section>
  );
}

export function SeeAll({ label, href }: { label: string; href: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      {label}
      <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}

/** A URL path, shortened in the middle so both ends stay readable (06 §9.4 PageLink). */
export function PageLink({ path, href, max = 38 }: { path: string; href: string; max?: number }) {
  const short = path.length > max ? `${path.slice(0, Math.ceil(max / 2) - 2)}…${path.slice(-Math.floor(max / 2) + 1)}` : path;
  return (
    <Link href={href} title={path} className="truncate font-medium hover:underline hover:underline-offset-4">
      {short}
    </Link>
  );
}
