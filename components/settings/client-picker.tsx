"use client";

import { Checkbox } from "@/components/ui/checkbox";
import type { ClientRef } from "@/lib/data/types";

// Pick the clients someone sees: a checkbox per live client.

export function ClientPicker({ id, clients, value, onChange, invalid }: { id: string; clients: ClientRef[]; value: string[]; onChange: (ids: string[]) => void; invalid?: boolean }) {
  // An error is announced by the field around it (FormField); the boxes carry it too.
  if (!clients.length) return <p className="text-sm text-muted-foreground">This organization has no clients yet: add one on Clients first.</p>;
  return (
    <ul id={id} className="flex flex-col gap-1.5">
      {clients.map((c) => (
        <li key={c.id}>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={value.includes(c.id)} aria-invalid={invalid || undefined} onCheckedChange={(on) => onChange(on ? [...value, c.id] : value.filter((v) => v !== c.id))} />
            {c.name}
          </label>
        </li>
      ))}
    </ul>
  );
}
