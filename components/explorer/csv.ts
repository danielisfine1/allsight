import { bucketsOf } from "@/lib/dates";
import type { ExplorerDimension, ExplorerFilter, ExplorerQuery, ExplorerResponse } from "@/lib/data/types";
import { DIMENSION_INFO, METRIC_INFO, seriesLabel, sourceLabel, valueLabel } from "./catalog";
import { alignedCompare } from "./model";

// The Explorer's CSV (05 §3 "Export"; contract-for-backend §15): every series
// the answer holds (the table's, not only the charted ones), one row per
// bucket, with its provenance, qualifiers, source, k / n and interval, the
// comparison value, and the query as header lines, so a number never leaves
// AllSight without where it came from.

const cell = (value: unknown) => {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\n#]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function describeFilter(f: ExplorerFilter, labels: Map<string, string> = new Map()): string {
  const dim = f.dim as ExplorerDimension;
  return `${DIMENSION_INFO[f.dim].label} ${f.op === "in" ? "is" : "is not"} ${f.values.map((v) => labels.get(`${f.dim}:${v}`) ?? valueLabel(dim, v)).join(" or ")}`;
}

export function explorerCsv(result: ExplorerResponse, query: ExplorerQuery, site: { host: string; timezone: string }, now = new Date()): string {
  const dims = [...new Set(result.series.flatMap((s) => Object.keys(s.key)))] as ExplorerDimension[];
  const lines = [
    `# AllSight Explorer, ${site.host}`,
    `# range: ${query.range.from} to ${query.range.to}, days in ${site.timezone}, by ${query.grain}`,
    `# compare: ${query.compare ? `${query.compare.from} to ${query.compare.to} (${query.compare.mode.replace("_", " ")})` : "none"}`,
    `# filters: ${query.filters.length ? query.filters.map((f) => describeFilter(f)).join("; ") : "none"}`,
    `# exported: ${now.toISOString()}`,
    [
      "metric",
      "series",
      ...dims.flatMap((d) => [d, `${d}_label`]),
      "date_from",
      "date_to",
      "value",
      "k",
      "n",
      "lo",
      "hi",
      "partial",
      "gap",
      "compare_value",
      "provenance",
      "qualifiers",
      "source",
      "definition_version",
      "unsupported_filters",
    ].join(","),
  ];
  const buckets = bucketsOf(query.range.from, query.range.to, query.grain);
  for (const s of result.series) {
    const byDate = new Map(s.points.map((p) => [p.t, p]));
    const compare = alignedCompare(s, query);
    buckets.forEach((b, i) => {
      const p = byDate.get(b.from);
      const gap = s.gaps.find((g) => g.from <= b.from && b.from <= g.to);
      const before = compare?.[i];
      lines.push(
        [
          METRIC_INFO[s.metric].label,
          seriesLabel(s, false),
          ...dims.flatMap((d) => [s.key[d] ?? (s.rest ? "__rest__" : ""), s.key[d] !== undefined ? valueLabel(d, s.key[d]!, s.labels[d]) : ""]),
          b.from,
          b.to,
          p?.v,
          p?.k,
          p?.n,
          p?.lo,
          p?.hi,
          p ? String(!!p.partial) : "",
          gap?.reason,
          before?.v,
          s.provenance,
          s.qualifiers.join(" "),
          sourceLabel(s.source),
          s.definitionVersion,
          s.unsupportedFilters.join(" "),
        ]
          .map(cell)
          .join(","),
      );
    });
  }
  return lines.join("\n");
}
