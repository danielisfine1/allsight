"use client";

import { useRouter } from "next/navigation";
import { SimpleSelect } from "./simple-select";

// A select whose options are links: choosing one navigates (filters kept in the URL).

export function SimpleSelectLinks({ label, value, options }: { label: string; value: string; options: { value: string; label: string; href: string }[] }) {
  const router = useRouter();
  return (
    <SimpleSelect
      value={value || "__all"}
      options={options.map((o) => ({ value: o.value || "__all", label: o.label }))}
      onChange={(v) => {
        const option = options.find((o) => (o.value || "__all") === v);
        if (option) router.push(option.href, { scroll: false });
      }}
      label={label}
      size="sm"
    />
  );
}
