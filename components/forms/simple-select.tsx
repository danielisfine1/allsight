"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

// A single-choice select from a list of options, on shadcn's Select.

export function SimpleSelect<T extends string>({
  id,
  value,
  options,
  onChange,
  onBlur,
  placeholder,
  invalid,
  describedBy,
  size = "default",
  className,
  label,
}: {
  id?: string;
  value: T | "";
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  onBlur?: () => void;
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
  size?: "sm" | "default";
  className?: string;
  /** Accessible name when there's no visible label pointing at `id`. */
  label?: string;
}) {
  return (
    <Select
      value={value || null}
      items={options}
      onValueChange={(next) => next && onChange(next as T)}
      onOpenChange={(open) => !open && onBlur?.()}
    >
      <SelectTrigger id={id} size={size} aria-invalid={invalid || undefined} aria-describedby={describedBy} aria-label={label} className={cn("min-w-40", className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
