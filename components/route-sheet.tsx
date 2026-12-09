"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

// A sheet that is a route (03 §4.1): opened by navigating to its URL from
// inside the app; closing it (×, Esc, the backdrop) goes Back, which restores
// the page underneath exactly. Reload shows the full page instead.

export function RouteSheet({
  title,
  description,
  children,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        setOpen(false);
        router.back();
      }}
    >
      <SheetContent side="right" className={cn("w-full gap-0 overflow-y-auto p-0 data-[side=right]:sm:max-w-xl", className)}>
        <SheetHeader className="border-b px-5 py-4 pr-12">
          <SheetTitle className="text-base text-balance">{title}</SheetTitle>
          {description && <SheetDescription render={<div />}>{description}</SheetDescription>}
        </SheetHeader>
        <div className="flex flex-col gap-4 px-5 py-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
