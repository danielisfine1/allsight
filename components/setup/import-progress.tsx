"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { formatCount } from "@/lib/format";

// Importing a source's history (09 §3 backfilling): progress, rows and time
// left, refreshed every few seconds until it's done (contract-for-backend §14).
// Cloudflare imports days; GA4 (W5-D) months.

export function ImportProgress({
  progress,
  rows,
  etaSeconds,
  days,
  source = "Cloudflare",
  unit = "days",
}: {
  progress: number;
  rows: number;
  etaSeconds: number;
  days: number;
  source?: string;
  unit?: "days" | "months";
}) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <Progress value={Math.round(progress * 100)} className="w-full max-w-md gap-1.5">
      <ProgressLabel className="text-sm">
        Importing {days} {unit} of history from {source}…
      </ProgressLabel>
      <ProgressValue className="text-xs" />
      <p className="order-last w-full text-xs text-muted-foreground tabular-nums">
        {formatCount(rows)} rows so far · about {etaSeconds < 90 ? `${etaSeconds} s` : `${Math.round(etaSeconds / 60)} min`} left. You can leave this page: it carries on, and the checklist shows when it&apos;s done.
      </p>
    </Progress>
  );
}
