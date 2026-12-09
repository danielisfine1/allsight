"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useTransition } from "react";
import { cn } from "@/lib/utils";

// URL changes from the control bar and chart headers run in one transition, so
// the page keeps its previous frame (at 60 % opacity) until the new one is
// ready: no skeleton flash, no layout jump (05 §3 "Refetch").

type Pending = { pending: boolean; navigate: (href: string) => void };

const PendingContext = createContext<Pending>({ pending: false, navigate: () => {} });

export function PendingProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const navigate = (href: string) => startTransition(() => router.push(href, { scroll: false }));
  return <PendingContext.Provider value={{ pending, navigate }}>{children}</PendingContext.Provider>;
}

export function usePending(): Pending {
  return useContext(PendingContext);
}

/** Content that dims while new data loads. */
export function PendingRegion({ children, className }: { children: React.ReactNode; className?: string }) {
  const { pending } = usePending();
  return (
    <div aria-busy={pending} className={cn("transition-opacity duration-150", pending && "opacity-60", className)}>
      {children}
    </div>
  );
}
