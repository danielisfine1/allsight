"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ChevronLeft, ChevronRight, Link2 } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// ← / → step through the sibling runs (same prompt and engine), replacing the
// URL so Back still closes the inspector (08 §8 keyboard).

export function InspectorNav({ prev, next, position }: { prev: string | null; next: string | null; position: string }) {
  const router = useRouter();
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || target?.closest("input, textarea, select, [contenteditable=true], [role=group]")) return;
      if (e.key === "ArrowLeft" && prev) router.replace(prev, { scroll: false });
      if (e.key === "ArrowRight" && next) router.replace(next, { scroll: false });
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prev, next, router]);

  return (
    <div className="flex items-center gap-1">
      <Link
        href={prev ?? "#"}
        replace
        scroll={false}
        aria-disabled={!prev}
        aria-label="Previous run (←)"
        className={cn(buttonVariants({ variant: "outline", size: "icon-sm" }), !prev && "pointer-events-none opacity-40")}
      >
        <ChevronLeft />
      </Link>
      <span className="px-1 text-xs text-muted-foreground tabular-nums">{position}</span>
      <Link
        href={next ?? "#"}
        replace
        scroll={false}
        aria-disabled={!next}
        aria-label="Next run (→)"
        className={cn(buttonVariants({ variant: "outline", size: "icon-sm" }), !next && "pointer-events-none opacity-40")}
      >
        <ChevronRight />
      </Link>
      <Button
        variant="ghost"
        size="sm"
        onClick={async () => {
          await navigator.clipboard.writeText(window.location.href);
          toast.success("Link copied. It opens this run's answer.");
        }}
      >
        <Link2 />
        Copy link
      </Button>
    </div>
  );
}
