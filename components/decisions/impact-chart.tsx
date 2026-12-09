"use client";

import { useMemo } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { sourceName } from "@/components/overview/shared";
import { METRICS } from "@/lib/data/catalog";
import type { Annotation, ImpactAssessment } from "@/lib/data/types";
import { formatRange } from "@/lib/format";

// The before / after chart (07 §4.2): the metric across both windows, before
// in a neutral wash, the settling days hatched and excluded, after in the
// accent wash, the decision and its confounders on the rail.

export function ImpactChart({ assessment, annotations, title, siteBase, timezone, height = 200 }: { assessment: ImpactAssessment; annotations: Annotation[]; title: string; siteBase: string; timezone: string; height?: number }) {
  const s = assessment.series;
  const info = METRICS[assessment.metric];
  const model: ChartModel | null = useMemo(() => {
    if (!s) return null;
    const confounders = new Set(assessment.confounders.map((c) => c.ref));
    return {
      series: [
        {
          id: assessment.metric,
          label: `${info.label} · ${assessment.scope}`,
          color: "var(--foreground)",
          provenance: s.provenance,
          source: sourceName(s.source),
          qualifiers: s.qualifiers,
          points: s.points,
          gaps: s.gaps,
        },
      ],
      unit: s.unit,
      grain: "day",
      range: { from: assessment.windows.before.from, to: s.points.at(-1)?.t ?? assessment.windows.after.to },
      annotations: annotations
        .filter((a) => a.type !== "data_gap" || a.relevantMetrics.includes(assessment.metric))
        .map((a) => ({ ...a, relevant: a.id === assessment.decisionId || confounders.has(a.id) || a.type === "data_gap" })),
      metricLabel: `${info.label} for ${assessment.scope}, before and after the decision`,
      windows: assessment.windows,
    };
  }, [s, assessment, annotations, info.label]);

  return (
    <ChartFrame
      id={`impact-${assessment.metric}`}
      title={title}
      subtitle={`${info.label} · ${assessment.scope} · ${formatRange(assessment.windows.before.from, assessment.windows.after.to)} · daily · grey: before, hatched: settling (excluded), tinted: after`}
      model={model}
      empty={s ? null : <EmptyState variant="awaiting">No data in these windows yet.</EmptyState>}
      timezone={timezone}
      height={height}
      hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${siteBase}/decisions/${a.id}` : null)}
      status={<p>Source: {s ? sourceName(s.source) : "—"} · method {assessment.methodVersion}</p>}
    />
  );
}
