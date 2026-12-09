"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Flag, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useLogDecision } from "@/components/decisions/log-decision";
import { removeDecision, reviewChange, undoRemoveDecision } from "@/app/actions/decisions";
import type { Decision, DetectedChange } from "@/lib/data/types";

// Edit and delete a decision (07 §4.2 header), and review a detected change
// (07 §2.3): log it as a decision, or dismiss it. Delete asks first and can
// be undone from the toast (02 §5 rule 5).

type Ref = { org: string; host: string };

export function DecisionActions({ siteRef, decision, listHref }: { siteRef: Ref; decision: Decision; listHref: string }) {
  const log = useLogDecision();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [pending, startTransition] = useTransition();

  function remove() {
    startTransition(async () => {
      const result = await removeDecision(siteRef, decision.id);
      setConfirm(false);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`Deleted: ${decision.title}`, {
        action: {
          label: "Undo",
          onClick: async () => {
            await undoRemoveDecision(siteRef, result.decision);
            router.refresh();
          },
        },
      });
      router.push(listHref);
    });
  }

  return (
    <div className="flex flex-wrap gap-2">
      {log && (
        <Button size="sm" variant="outline" onClick={() => log.open({ edit: decision })}>
          <Pencil />
          Edit
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
        <Trash2 />
        Delete
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{decision.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears from every chart and its before / after evidence goes with it. You can undo this for a few seconds afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove} disabled={pending}>
              Delete decision
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function ReviewActions({ siteRef, change }: { siteRef: Ref; change: DetectedChange }) {
  const log = useLogDecision();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap gap-2">
      {log && (
        <Button size="sm" onClick={() => log.open({ detected: change })}>
          <Flag />
          Log as decision
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await reviewChange(siteRef, change.id, "dismissed");
            if (!result.ok) return void toast.error(result.error);
            toast.success("Dismissed. It stays on the charts as a faint marker: the change still happened.", {
              action: {
                label: "Undo",
                onClick: async () => {
                  await reviewChange(siteRef, change.id, "to_review");
                  router.refresh();
                },
              },
            });
          })
        }
      >
        <X />
        Dismiss
      </Button>
    </div>
  );
}

export function NewDecisionButton() {
  const log = useLogDecision();
  if (!log) return null;
  return (
    <Button size="sm" onClick={() => log.open()}>
      <Flag />
      Log a change
    </Button>
  );
}
