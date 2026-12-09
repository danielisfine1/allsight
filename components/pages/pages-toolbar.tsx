"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { FolderTree, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { SimpleSelect } from "@/components/forms/simple-select";
import { usePending } from "@/components/pending";

// Path search, folder roll-up and kind (05 §8.1), plus the crawler a row on
// the Crawlers page drilled in with. All of it is in the URL.

export function PagesToolbar({ crawler }: { crawler: { id: string; token: string } | null }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const [q, setQ] = useState(search.get("q") ?? "");

  function go(patch: Record<string, string | null>) {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    next.delete("page");
    const query = next.toString();
    navigate(query ? `${pathname}?${query}` : pathname);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: q.trim() });
        }}
        className="flex items-center gap-1.5"
      >
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search paths, like /blog/" aria-label="Search page paths" className="h-8 w-64 pl-8" />
        </div>
        <Button type="submit" variant="outline" size="sm">
          Search
        </Button>
        {search.get("q") && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQ("");
              go({ q: null });
            }}
          >
            Clear
          </Button>
        )}
      </form>
      <Toggle variant="outline" size="sm" pressed={search.get("group") === "folder"} onPressedChange={(on) => go({ group: on ? "folder" : null })}>
        <FolderTree />
        Group by folder
      </Toggle>
      <SimpleSelect
        value={search.get("kind") === "all" ? "all" : "documents"}
        options={[
          { value: "documents", label: "Documents" },
          { value: "all", label: "All files (robots.txt, sitemaps…)" },
        ]}
        onChange={(kind) => go({ kind: kind === "all" ? "all" : null })}
        label="Kind"
        size="sm"
      />
      {crawler && (
        <span className="inline-flex h-7 items-center gap-1 rounded-md border bg-accent-brand-wash px-2 text-xs">
          Crawler is <span className="font-medium">{crawler.token}</span>
          <button type="button" aria-label={`Remove the ${crawler.token} filter`} onClick={() => go({ crawler: null })} className="flex size-5 items-center justify-center rounded-sm hover:bg-muted">
            <X className="size-3" />
          </button>
        </span>
      )}
    </div>
  );
}
