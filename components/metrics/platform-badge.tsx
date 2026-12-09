import { ALL_OTHERS, PLATFORMS, platformColor } from "@/lib/data/catalog";
import type { PlatformId } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// Platform name with its fixed colour as a small swatch: the swatch carries
// the series identity, the text stays ink (06 §3.3, §9.4).

export function PlatformBadge({ platform, members, className }: { platform: PlatformId | "rest"; members?: number; className?: string }) {
  const name = platform === "rest" ? ALL_OTHERS : PLATFORMS[platform].name;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: platformColor(platform) }} />
      <span className="truncate">{name}</span>
      {platform === "rest" && members !== undefined && <span className="text-xs text-muted-foreground">({members})</span>}
    </span>
  );
}
