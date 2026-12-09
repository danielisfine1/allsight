import { cn } from "@/lib/utils";

// The AllSight mark (D25): one lid arc over a round iris, the pupil in the
// accent. Ink follows currentColor, so it suits light and dark surfaces.

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={cn("size-5 shrink-0", className)}>
      <path d="M10 32A23.13 23.13 0 0 1 54 32" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />
      <circle cx="32" cy="36.5" r="12" fill="currentColor" />
      <circle cx="32" cy="36.5" r="4.6" fill="var(--accent-brand)" />
    </svg>
  );
}
