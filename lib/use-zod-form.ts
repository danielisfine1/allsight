"use client";

import { useState } from "react";
import type { z } from "zod";

// Form state with real-time validation against a zod schema: a field's
// message shows once it has been left (or the form submitted), then updates
// on every change. Server errors (a taken slug, a rejected token) can be set
// per field and clear when that field changes.

export function useZodForm<S extends z.ZodType<unknown, Record<string, unknown>>>(schema: S, initial: z.input<S>) {
  type Values = z.input<S>;
  const [values, setValues] = useState<Values>(initial);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});

  const result = schema.safeParse(values);
  const errors: Record<string, string> = {};
  if (!result.success) {
    for (const issue of result.error.issues) {
      const key = issue.path.join(".");
      errors[key] ??= issue.message;
    }
  }

  function set<K extends keyof Values & string>(key: K, value: Values[K]) {
    setValues((v) => ({ ...v, [key]: value }));
    setServerErrors((e) => {
      if (!Object.keys(e).some((k) => k === key || k.startsWith(`${key}.`))) return e;
      return Object.fromEntries(Object.entries(e).filter(([k]) => k !== key && !k.startsWith(`${key}.`)));
    });
  }

  function touch(key: string) {
    setTouched((t) => (t.has(key) ? t : new Set(t).add(key)));
  }

  /** The message to show for a field (or an item of a list field: "prompts.1"), if any. */
  function error(key: string): string | undefined {
    if (serverErrors[key]) return serverErrors[key];
    const top = key.split(".")[0];
    if (!submitted && !touched.has(key) && !touched.has(top)) return undefined;
    return errors[key];
  }

  /** Marks the form submitted; returns the parsed values when they're valid. */
  function submit(): z.output<S> | null {
    setSubmitted(true);
    return result.success && !Object.keys(serverErrors).length ? result.data : null;
  }

  return {
    values,
    set,
    touch,
    error,
    errors,
    valid: result.success,
    submitted,
    submit,
    setServerError: (key: string, message: string) => setServerErrors((e) => ({ ...e, [key]: message })),
    reset: (next: Values = initial) => {
      setValues(next);
      setTouched(new Set());
      setSubmitted(false);
      setServerErrors({});
    },
    /** Props for a text input bound to a field. */
    bind: <K extends keyof Values & string>(key: K) => ({
      id: key,
      name: key,
      value: values[key] as string,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(key, e.target.value as Values[K]),
      onBlur: () => touch(key),
      "aria-invalid": error(key) ? true : undefined,
      "aria-describedby": [`${key}-description`, error(key) ? `${key}-error` : null].filter(Boolean).join(" "),
    }),
  };
}

export type ZodForm = ReturnType<typeof useZodForm>;
