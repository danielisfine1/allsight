import type { Point } from "@/lib/data/types";
import { formatChange } from "@/lib/format";
import { cn } from "@/lib/utils";

// A server-rendered SVG path: no chart JS, no axes. The last point is hollow
// when its bucket is incomplete (05 §4.6). role="img" with a text summary.

const MAX_POINTS = 40;

function downsample(points: Point[]): Point[] {
  if (points.length <= MAX_POINTS) return points;
  const size = points.length / MAX_POINTS;
  return Array.from({ length: MAX_POINTS }, (_, i) => {
    const chunk = points.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    const v = chunk.reduce((s, p) => s + p.v, 0) / chunk.length;
    return { t: chunk[0].t, v, partial: chunk.some((p) => p.partial) };
  });
}

export function Sparkline({
  points,
  label,
  width = 96,
  height = 24,
  className,
}: {
  points: Point[];
  /** What the line shows, for the text summary: "AI crawler requests". */
  label: string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const data = downsample(points);
  if (data.length < 2) return null;
  const values = data.map((p) => p.v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = 2.5;
  const x = (i: number) => pad + (i / (data.length - 1)) * (width - pad * 2);
  const y = (v: number) => (max === min ? height / 2 : pad + (1 - (v - min) / (max - min)) * (height - pad * 2));
  const path = data.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const last = data.at(-1)!;
  const first = data[0].v;
  const change = first > 0 ? (last.v - first) / first : null;
  const trend = change === null ? "" : change > 0.05 ? `trend up ${formatChange(change, "pct")}` : change < -0.05 ? `trend down ${formatChange(change, "pct")}` : "flat";

  return (
    <svg
      role="img"
      aria-label={`${label}: ${trend || "trend"} across the range`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("shrink-0 overflow-visible text-ink-secondary", className)}
    >
      <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle
        cx={x(data.length - 1)}
        cy={y(last.v)}
        r={2.25}
        className={last.partial ? "fill-card" : "fill-current"}
        stroke="currentColor"
        strokeWidth={1.25}
      />
    </svg>
  );
}
