"use client";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";

// The frame stays, the message says what happened and keeps the filters
// (they're in the URL), with the request id to quote (09 §4 "Error").
export default function OverviewError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <EmptyState
        variant="error"
        title="We couldn't load this site's data"
        actions={
          <Button variant="outline" size="sm" onClick={reset}>
            Try again
          </Button>
        }
      >
        Your range and filters are kept.
        {error.digest && (
          <>
            {" "}
            Request id <code className="font-mono text-xs">{error.digest}</code>.
          </>
        )}
      </EmptyState>
    </div>
  );
}
