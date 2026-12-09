"use client";

import { Flag, Link2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLogDecision } from "@/components/decisions/log-decision";

// "Log a change for this page" (scope pre-filled) and "Copy link" (05 §8.2).

export function LogForPage({ path, variant = "default" }: { path: string; variant?: "default" | "outline" }) {
  const log = useLogDecision();
  if (!log) return null;
  return (
    <Button size="sm" variant={variant} onClick={() => log.open({ affects: { urls: [path] } })}>
      <Flag />
      Log a change for this page
    </Button>
  );
}

export function CopyLink() {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        await navigator.clipboard.writeText(window.location.href);
        toast.success("Link copied. It opens this page's profile with the same range and filters.");
      }}
    >
      <Link2 />
      Copy link
    </Button>
  );
}
