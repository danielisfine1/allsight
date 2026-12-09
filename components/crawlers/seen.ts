import { formatAgo, formatDate } from "@/lib/format";

// When something was last seen: a timestamp reads as "3 h ago"; a site-local
// date (rollups keep days, not times) reads as the day, "14 Oct".

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function formatSeen(at: string): string {
  return DAY.test(at) ? formatDate(at) : formatAgo(at);
}
