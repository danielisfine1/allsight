import { PLATFORMS, platformColor } from "@/lib/data/catalog";
import type { PlatformId } from "@/lib/data/types";
import { formatPercent } from "@/lib/format";

// A page's crawler requests by platform as a tiny 100 % stacked bar in the
// fixed platform colours (05 §8.1): six platforms at most, the rest grey.

export function PlatformBar({ byPlatform, width = 72 }: { byPlatform: Partial<Record<PlatformId, number>>; width?: number }) {
  const entries = (Object.entries(byPlatform) as [PlatformId, number][]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (!total) return <span className="text-xs text-muted-foreground">—</span>;
  const top = entries.slice(0, 6);
  const rest = entries.slice(6).reduce((s, [, v]) => s + v, 0);
  const label = [...top.map(([p, v]) => `${PLATFORMS[p].name} ${formatPercent(v / total)}`), ...(rest ? [`others ${formatPercent(rest / total)}`] : [])].join(", ");
  return (
    <span role="img" aria-label={`By platform: ${label}`} title={label} className="flex h-2 overflow-hidden rounded-full bg-muted" style={{ width }}>
      {top.map(([p, v]) => (
        <span key={p} style={{ width: `${(v / total) * 100}%`, background: platformColor(p) }} />
      ))}
      {rest > 0 && <span style={{ width: `${(rest / total) * 100}%`, background: "var(--chart-context)" }} />}
    </span>
  );
}
