"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { Bookmark, ChevronDown, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { usePending } from "@/components/pending";
import type { SiteRef } from "@/app/actions/access";
import { deleteExplorerView, saveExplorerView } from "@/app/[org]/[site]/explorer/actions";
import type { SavedView, SavedViewList } from "@/lib/data/types";

// Saved views (05 §2.2, 03 §6.3): a name for the current URL, kept for
// yourself or shared with everyone who can see the site. Opening one is
// following its link; saving over one you own updates it in place.

export function SavedViews({ views, site }: { views: SavedViewList; site: { ref: SiteRef; base: string } }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const state = search.toString();
  const current = views.views.find((v) => v.state === state) ?? null;
  const [editing, setEditing] = useState<{ view: SavedView | null } | null>(null);
  const [busy, start] = useTransition();
  const mine = views.views.filter((v) => v.owner.isYou);
  const shared = views.views.filter((v) => !v.owner.isYou);

  function remove(view: SavedView) {
    start(async () => {
      const result = await deleteExplorerView(site.ref, view.id);
      if (result.ok) toast.success(`"${view.name}" deleted.`);
      else toast.error(result.error);
    });
  }

  const item = (v: SavedView) => (
    <DropdownMenuItem key={v.id} onClick={() => navigate(v.state ? `${pathname}?${v.state}` : pathname)} className="group flex items-center gap-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{v.name}</span>
        <span className="text-xs text-muted-foreground">
          {v.owner.isYou ? (v.shared ? "Yours, shared" : "Only you") : `By ${v.owner.name}`}
        </span>
      </span>
      {v.state === state && <span className="text-xs text-muted-foreground">open</span>}
      {v.canDelete && (
        <button
          type="button"
          aria-label={`Delete ${v.name}`}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            remove(v);
          }}
          className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </DropdownMenuItem>
  );

  return (
    <>
      {views.canSave && (
        <Button variant="outline" size="sm" onClick={() => setEditing({ view: current?.canEdit ? current : null })}>
          <Bookmark />
          {current?.canEdit ? "Update view" : "Save view"}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={!views.views.length} />}>
          Views
          <span className="text-muted-foreground tabular-nums">{views.views.length}</span>
          <ChevronDown className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          {mine.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>Yours</DropdownMenuLabel>
              {mine.map(item)}
            </DropdownMenuGroup>
          )}
          {mine.length > 0 && shared.length > 0 && <DropdownMenuSeparator />}
          {shared.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex items-center gap-1.5">
                <Users className="size-3.5" />
                Shared with everyone on this site
              </DropdownMenuLabel>
              {shared.map(item)}
            </DropdownMenuGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {current && <span className="text-xs text-muted-foreground">Viewing “{current.name}”</span>}
      {editing && <SaveDialog site={site.ref} state={state} view={editing.view} onClose={() => setEditing(null)} />}
    </>
  );
}

function SaveDialog({ site, state, view, onClose }: { site: SiteRef; state: string; view: SavedView | null; onClose: () => void }) {
  const [name, setName] = useState(view?.name ?? "");
  const [shared, setShared] = useState(view?.shared ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  function save(asNew: boolean) {
    start(async () => {
      const result = await saveExplorerView(site, { ...(view && !asNew ? { id: view.id } : {}), name: name.trim(), state, shared });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(`"${result.view.name}" saved${result.view.shared ? " and shared" : ""}.`);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{view ? "Update this view" : "Save this view"}</DialogTitle>
          <DialogDescription>Saves the metrics, breakdowns, filters, range and options exactly as they are now.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save(false);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="view-name">Name</Label>
            <Input id="view-name" value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} aria-invalid={!!error || undefined} aria-describedby={error ? "view-error" : undefined} />
            {error && (
              <p id="view-error" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="view-shared" className="flex flex-col items-start gap-0.5 font-normal">
              Share with everyone who can see this site
              <span className="text-xs text-muted-foreground">Your team and the client&apos;s own users see it under Views; only you can change it.</span>
            </Label>
            <Switch id="view-shared" checked={shared} onCheckedChange={setShared} />
          </div>
          <DialogFooter>
            {view && (
              <Button type="button" variant="ghost" disabled={busy || !name.trim()} onClick={() => save(true)}>
                Save as new
              </Button>
            )}
            <Button type="submit" disabled={busy || !name.trim()}>
              {view ? "Update" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
