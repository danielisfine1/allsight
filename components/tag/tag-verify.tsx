"use client";

import { useEffect, useRef, useState } from "react";
import { CircleCheck, ExternalLink, Hourglass, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkSiteTag } from "@/app/actions/tag";
import type { TagVerify as TagVerifyResult } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";

// "Verify" (02 F6 step 3, 09 §3 awaiting_first_data): opens the site with a
// one-time code (?allsight_verify=…), which makes the tag send one test hit
// whatever the consent, then asks AllSight every 3 seconds for 3 minutes
// whether it arrived. It says what it found: the hit and its page, a tag
// waiting for consent, a hit from a hostname that isn't the site's, or
// nothing, with the usual reasons.

type Ref = { org: string; host: string };

const EVERY_MS = 3_000;
const FOR_MS = 3 * 60_000;

function newCode(): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => alphabet[b % 62]).join("");
}

type State = { phase: "idle" } | { phase: "listening"; code: string; since: number; last?: TagVerifyResult } | { phase: "seen"; result: TagVerifyResult } | { phase: "timeout"; last?: TagVerifyResult };

export function TagVerify({ siteRef, host }: { siteRef: Ref; host: string }) {
  const [state, setState] = useState<State>({ phase: "idle" });
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  useEffect(() => {
    if (state.phase !== "listening") return;
    const { code, since } = state;
    timer.current = setTimeout(async () => {
      const answer = await checkSiteTag(siteRef, code);
      if (!answer.ok) {
        setError(answer.error);
        return setState({ phase: "idle" });
      }
      if (answer.result.seen) return setState({ phase: "seen", result: answer.result });
      if (Date.now() - since > FOR_MS) return setState({ phase: "timeout", last: answer.result });
      setState({ phase: "listening", code, since, last: answer.result });
    }, EVERY_MS);
    return () => void (timer.current && clearTimeout(timer.current));
  }, [state, siteRef]);

  function start() {
    const code = newCode();
    setError(null);
    window.open(`https://${host}/?allsight_verify=${code}`, "_blank", "noopener");
    setState({ phase: "listening", code, since: Date.now() });
  }

  const rejected = state.phase === "listening" || state.phase === "timeout" ? state.last?.rejectedHost : null;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={start} variant={state.phase === "seen" ? "outline" : "default"}>
          <ExternalLink />
          {state.phase === "idle" ? "Open the site and check" : "Check again"}
        </Button>
        <span className="text-xs text-muted-foreground">
          Opens <code className="font-mono">https://{host}/</code> in a new tab with a one-time code.
        </span>
      </div>
      <div aria-live="polite" className="flex flex-col gap-2">
        {state.phase === "listening" && (
          <p className="flex items-center gap-2">
            <Hourglass aria-hidden className="size-4 animate-pulse text-muted-foreground" />
            Listening for the test hit… keep this page open while the site loads in the other tab.
          </p>
        )}
        {state.phase === "seen" && (
          <div className="flex flex-col gap-1 rounded-md border p-3">
            <p className="flex items-center gap-2 font-medium">
              <CircleCheck aria-hidden className="size-4 text-status-good" />
              Test hit from {state.result.host}
              {state.result.path} {state.result.at ? formatAgo(state.result.at) : ""}: the tag is on the page.
            </p>
            {state.result.consent === "pending" && (
              <p className="text-ink-secondary">
                It&apos;s waiting for consent: nothing else is sent until the cookie banner allows analytics. Accept it in that tab to see your own visit counted (from an AI assistant&apos;s link only).
              </p>
            )}
            {state.result.consent === "denied" && <p className="text-ink-secondary">The banner refused analytics in that tab, so the tag sends nothing else there. That&apos;s the visitor&apos;s choice working.</p>}
            {(state.result.consent === "none" || state.result.consent === "granted") && (
              <p className="text-ink-secondary">Page views now arrive as counts; visits from AI assistants are kept in full. Only those show up as AI-referred visits.</p>
            )}
          </div>
        )}
        {rejected && (
          <p role="alert" className="flex items-start gap-2 text-status-serious">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            A hit came from {rejected}, which isn&apos;t one of this site&apos;s hostnames, so it isn&apos;t counted. If that address is this site too, add it in Site settings.
          </p>
        )}
        {state.phase === "timeout" && (
          <div role="alert" className="flex flex-col gap-1 rounded-md border border-status-warning/40 bg-status-warning/5 p-3">
            <p className="font-medium">Nothing arrived in 3 minutes.</p>
            <ul className="list-disc pl-5 text-ink-secondary">
              <li>Is the snippet in the page&apos;s &lt;head&gt;, with this tag id? View the page&apos;s source to check.</li>
              <li>A caching plugin or CDN may still serve the page without it: clear the cache.</li>
              <li>Ad blockers and privacy extensions block analytics scripts: try a private window without extensions.</li>
              {state.last?.lastHitAt && <li>The tag&apos;s last hit from anyone arrived {formatAgo(state.last.lastHitAt)}.</li>}
            </ul>
          </div>
        )}
        {error && (
          <p role="alert" className="text-status-serious">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
