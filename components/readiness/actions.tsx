"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Eye, EyeOff, Flag, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLogDecision } from "@/components/decisions/log-decision";
import { checkNow, setWatched } from "@/app/actions/readiness";
import type { DecisionCategory, PlatformId } from "@/lib/data/types";

// What a user does on the Readiness report and a page's score card: check
// now, log a fix as a decision (so its before / after is tracked), and pick
// the pages to score. Owners, admins and specialists only: the page doesn't
// render these for anyone else.

type Ref = { org: string; host: string };

export function CheckNowButton({ siteRef, busy }: { siteRef: Ref; busy: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending || busy}
      onClick={() =>
        startTransition(async () => {
          const result = await checkNow(siteRef);
          if (!result.ok) return void toast.error(result.error);
          if (result.queued) toast.success(result.note);
          else toast.info(result.note);
        })
      }
    >
      <RefreshCw className={pending || busy ? "animate-spin" : undefined} />
      {busy ? "Checking…" : "Check now"}
    </Button>
  );
}

export function LogFixButton({ decision, why }: { decision: { title: string; category: DecisionCategory; platforms: PlatformId[]; urls: string[] }; why: string }) {
  const log = useLogDecision();
  if (!log) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        log.open({
          suggested: { title: decision.title, category: decision.category, description: `From the AI Readiness report: ${why}` },
          affects: { urls: decision.urls, platforms: decision.platforms },
        })
      }
    >
      <Flag />
      Log the fix as a decision
    </Button>
  );
}

export function WatchButton({ siteRef, pageId, watched, disabled }: { siteRef: Ref; pageId: string; watched: boolean; disabled?: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant={watched ? "ghost" : "outline"}
      disabled={pending || disabled}
      onClick={() =>
        startTransition(async () => {
          const result = await setWatched(siteRef, { pageId }, !watched);
          if (!result.ok) return void toast.error(result.error);
          toast.success(watched ? "No longer scored. Its past scores stay." : "Watching: its first score arrives within a few minutes, then daily.");
        })
      }
    >
      {watched ? <EyeOff /> : <Eye />}
      {watched ? "Stop scoring" : "Score this page daily"}
    </Button>
  );
}

export function AddWatchedPage({ siteRef, host, full }: { siteRef: Ref; host: string; full: boolean }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await setWatched(siteRef, { url }, true);
          if (!result.ok) return void setError(result.error);
          setUrl("");
          toast.success(`Watching ${result.score.path}: its first score arrives within a few minutes.`);
          router.refresh();
        });
      }}
    >
      <label htmlFor="watch-url" className="text-xs font-medium text-muted-foreground">
        Add a page to score
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id="watch-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={`/pricing or https://${host}/pricing`}
          className="max-w-sm font-mono text-xs"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "watch-url-error" : undefined}
          disabled={full}
        />
        <Button type="submit" size="sm" disabled={pending || full || !url.trim()}>
          <Plus />
          Add
        </Button>
      </div>
      {error && (
        <p id="watch-url-error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
