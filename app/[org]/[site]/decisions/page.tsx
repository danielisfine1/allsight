import type { Metadata } from "next";
import Link from "next/link";
import { CircleHelp } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { NewDecisionButton, ReviewActions } from "@/components/decisions/decision-actions";
import { CATEGORY_ICONS, DiffView, StatusPill } from "@/components/decisions/decision-view";
import { CORRELATION_CAPTION } from "@/components/decisions/assessment";
import { EmptyState } from "@/components/empty-state";
import { SimpleSelectLinks } from "@/components/forms/select-links";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { isDemoSite } from "@/lib/data";
import { DECISION_CATEGORIES, EVIDENCE, METRICS, PLATFORMS } from "@/lib/data/catalog";
import { getDecisionList } from "@/lib/data/decisions";
import type { DecisionCategory, DecisionList, EvidenceCode } from "@/lib/data/types";
import { formatDate, formatMonth, formatTime } from "@/lib/format";
import { loadSitePage, param } from "@/lib/site-page";
import { cn } from "@/lib/utils";

// Decisions (07 §7): what's waiting for review, then every change as a
// timeline or a table, with its evidence. Each one opens its sheet; "Log a
// change" opens the dialog.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/decisions">): Promise<Metadata> {
  return { title: `Decisions · ${decodeURIComponent((await params).site)}` };
}

type Item = DecisionList["decisions"][number];

export default async function DecisionsPage({ params, searchParams }: PageProps<"/[org]/[site]/decisions">) {
  const p = await loadSitePage(params, searchParams);
  const list = await getDecisionList(p.userId, { siteId: p.site.id });
  const view = param(p.raw, "view") === "table" ? "table" : "timeline";
  const category = param(p.raw, "category") as DecisionCategory | undefined;
  const status = param(p.raw, "status");
  const evidence = param(p.raw, "evidence") as EvidenceCode | undefined;
  const items = list.decisions.filter((d) => (!category || d.category === category) && (!status || d.status === status) && (!evidence || d.evidence === evidence));
  const month = p.today.slice(0, 7);
  const planned = list.decisions.filter((d) => d.status === "planned").length;
  const assessed = list.decisions.filter((d) => d.evidence && d.evidence !== "insufficient_data" && d.at.slice(0, 7) === month).length;
  const href = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(p.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const q = next.toString();
    return q ? `${p.siteBase}/decisions?${q}` : `${p.siteBase}/decisions`;
  };
  const filtered = Boolean(category || status || evidence);

  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title="Decisions" purpose="The changes you made, and what moved after each one. They appear on every chart they're about." actions={<NewDecisionButton />} />
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

      <ul aria-label="Summary" className="flex flex-wrap gap-2 text-sm">
        <li className="rounded-md border bg-card px-3 py-1.5">
          To review <span className="font-medium tabular-nums">{list.toReview.length}</span>
        </li>
        <li className="rounded-md border bg-card px-3 py-1.5">
          Planned <span className="font-medium tabular-nums">{planned}</span>
        </li>
        <li className="rounded-md border bg-card px-3 py-1.5">
          Assessed this month <span className="font-medium tabular-nums">{assessed}</span>
        </li>
      </ul>

      {list.toReview.length > 0 && (
        <section aria-labelledby="review-title" className="flex flex-col gap-3 rounded-lg border border-dashed bg-card p-4">
          <h2 id="review-title" className="flex items-center gap-2 text-md font-medium">
            <CircleHelp aria-hidden className="size-4 text-muted-foreground" />
            To review · {list.toReview.length}
          </h2>
          <p className="text-xs text-muted-foreground">Changes AllSight detected on the site. Log them as decisions so their before and after is tracked, or dismiss them.</p>
          {list.toReview.map((c) => (
            <article key={c.id} className="flex flex-col gap-2 border-t pt-3">
              <p className="text-sm">
                <Link href={`${p.siteBase}/decisions/${c.id}`} className="font-medium hover:underline hover:underline-offset-4">
                  {c.title}
                </Link>{" "}
                <span className="text-muted-foreground">
                  · {formatDate(c.at.slice(0, 10), { year: true })} {formatTime(c.at, p.site.timezone)} (detected at the daily robots.txt fetch)
                </span>
              </p>
              <DiffView change={c} />
              <p className="text-xs text-muted-foreground">Affects: {c.affects.platforms.map((x) => PLATFORMS[x].name).join(", ")} on all pages</p>
              <ReviewActions siteRef={p.ref} change={c} />
            </article>
          ))}
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="View" className="inline-flex rounded-lg border p-0.5">
          {(["timeline", "table"] as const).map((v) => (
            <Link
              key={v}
              href={href({ view: v === "timeline" ? null : v })}
              aria-current={view === v ? "page" : undefined}
              className={cn("rounded-md px-2.5 py-1 text-sm", view === v ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {v === "timeline" ? "Timeline" : "Table"}
            </Link>
          ))}
        </nav>
        <SimpleSelectLinks
          label="Category"
          value={category ?? ""}
          options={[{ value: "", label: "All categories", href: href({ category: null }) }, ...(Object.keys(DECISION_CATEGORIES) as DecisionCategory[]).map((c) => ({ value: c, label: DECISION_CATEGORIES[c], href: href({ category: c }) }))]}
        />
        <SimpleSelectLinks
          label="Status"
          value={status ?? ""}
          options={[
            { value: "", label: "Any status", href: href({ status: null }) },
            { value: "planned", label: "Planned", href: href({ status: "planned" }) },
            { value: "done", label: "Done", href: href({ status: "done" }) },
            { value: "reverted", label: "Reverted", href: href({ status: "reverted" }) },
          ]}
        />
        <SimpleSelectLinks
          label="Evidence"
          value={evidence ?? ""}
          options={[{ value: "", label: "Any evidence", href: href({ evidence: null }) }, ...(Object.keys(EVIDENCE) as EvidenceCode[]).filter((e) => e !== "randomized").map((e) => ({ value: e, label: EVIDENCE[e].label, href: href({ evidence: e }) }))]}
        />
        {filtered && (
          <Link href={href({ category: null, status: null, evidence: null })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Clear filters
          </Link>
        )}
      </div>

      {!items.length ? (
        <div className="rounded-lg border bg-card p-6">
          {filtered ? (
            <EmptyState variant="filtered">No decisions match these filters.</EmptyState>
          ) : (
            <EmptyState variant="blank" actions={<NewDecisionButton />}>
              Log changes to robots.txt, content or schema, and each one appears on every chart with what moved after it.
            </EmptyState>
          )}
        </div>
      ) : view === "table" ? (
        <DecisionTable items={items} siteBase={p.siteBase} timezone={p.site.timezone} />
      ) : (
        <Timeline items={items} siteBase={p.siteBase} timezone={p.site.timezone} />
      )}
      <p className="text-xs text-muted-foreground">{CORRELATION_CAPTION}</p>
    </main>
  );
}

function day(at: string, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(at));
}

function Observed({ d }: { d: Item }) {
  if (!d.observed || !d.evidenceMetric) return null;
  const info = METRICS[d.evidenceMetric];
  return (
    <DeltaPill
      delta={{ abs: d.observed.abs, pct: d.observed.rate ? null : d.observed.pct, significant: d.evidence !== "no_detectable_change" }}
      unit={info.unit}
      polarity={info.polarity}
      sampled={d.observed.rate}
      compareLabel="after vs before"
    />
  );
}

function expectedText(d: Item): string | null {
  if (!d.expected) return null;
  return `${METRICS[d.expected.metric].label} ${d.expected.direction === "up" ? "↑" : d.expected.direction === "down" ? "↓" : "="} in ${d.expected.horizonDays} d`;
}

function Timeline({ items, siteBase, timezone }: { items: Item[]; siteBase: string; timezone: string }) {
  const months = new Map<string, Item[]>();
  for (const d of items) {
    const m = day(d.at, timezone).slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), d]);
  }
  return (
    <div className="flex flex-col gap-5">
      {[...months].map(([m, list]) => (
        <section key={m} aria-label={formatMonth(`${m}-01`)} className="flex flex-col gap-2">
          <h2 className="text-xs font-medium tracking-[0.04em] text-muted-foreground uppercase">{formatMonth(`${m}-01`)}</h2>
          <ol className="relative flex flex-col gap-3 border-l pl-6">
            {list.map((d) => {
              const Icon = CATEGORY_ICONS[d.category];
              return (
                <li key={d.id} className="relative rounded-lg border bg-card p-3">
                  <span
                    aria-hidden
                    className={cn(
                      "absolute top-4 -left-[35px] flex size-5 items-center justify-center rounded-full ring-4 ring-background",
                      d.status === "planned" ? "border border-dashed border-accent-brand bg-card text-accent-brand" : "bg-accent-brand text-card",
                    )}
                  >
                    <Icon className="size-3" strokeWidth={2.25} />
                  </span>
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                    <div className="flex min-w-0 flex-col gap-1">
                      <Link href={`${siteBase}/decisions/${d.id}`} className="font-medium hover:underline hover:underline-offset-4">
                        {d.title}
                      </Link>
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="tabular-nums">{formatDate(day(d.at, timezone), { year: true })}</span>
                        <span>{DECISION_CATEGORIES[d.category]}</span>
                        <StatusPill status={d.status} />
                        <span>· {d.createdBy}</span>
                        {d.source === "auto_detected" && <span>· from a detected change</span>}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Affects {d.affects.length ? d.affects.join(", ") : "the whole site"}
                        {expectedText(d) && ` · expected ${expectedText(d)}`}
                      </p>
                    </div>
                    {d.evidence && (
                      <div className="flex flex-col items-end gap-0.5">
                        <EvidenceBadge evidence={d.evidence} />
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          {d.evidenceMetric && METRICS[d.evidenceMetric].label}
                          <Observed d={d} />
                        </span>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

function DecisionTable({ items, siteBase, timezone }: { items: Item[]; siteBase: string; timezone: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[880px] text-sm">
        <caption className="sr-only">Decisions with their scope, expected outcome and evidence</caption>
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-medium">When</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Decision</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Affects</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Expected</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Evidence</th>
            <th scope="col" className="px-4 py-2.5 font-medium">Owner</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {items.map((d) => (
            <tr key={d.id} className="hover:bg-muted/40">
              <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{formatDate(day(d.at, timezone), { year: true })}</td>
              <th scope="row" className="px-3 py-2.5 text-left font-normal">
                <div className="flex flex-col">
                  <Link href={`${siteBase}/decisions/${d.id}`} className="font-medium hover:underline hover:underline-offset-4">
                    {d.title}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {DECISION_CATEGORIES[d.category]} · {d.status}
                  </span>
                </div>
              </th>
              <td className="max-w-56 px-3 py-2.5 text-xs">{d.affects.length ? `${d.affects.slice(0, 2).join(", ")}${d.affects.length > 2 ? ` +${d.affects.length - 2}` : ""}` : "Whole site"}</td>
              <td className="px-3 py-2.5 text-xs">{expectedText(d) ?? "—"}</td>
              <td className="px-3 py-2.5">
                {d.evidence ? (
                  <div className="flex flex-col gap-0.5">
                    <EvidenceBadge evidence={d.evidence} />
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      {d.evidenceMetric && METRICS[d.evidenceMetric].label}
                      <Observed d={d} />
                    </span>
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">Not assessed yet</span>
                )}
              </td>
              <td className="px-4 py-2.5 text-xs">{d.createdBy}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
