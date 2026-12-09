import "server-only";
import { createHmac } from "node:crypto";

// An optional external billing service (allsight.io runs one; a self-hosted
// copy has none, and every limit is off: server/src/entitlements.ts).
// BILLING_URL is where it is; the web app sends an organization's owners and
// admins there with a link signed with BILLING_LINK_SECRET (an HMAC-SHA256 of
// "org|email|name|exp", good for an hour), and reads the organization's plan
// with BILLING_TOKEN.

export function billingConfigured(): boolean {
  return Boolean(process.env.BILLING_URL?.trim() && process.env.BILLING_LINK_SECRET?.trim());
}

function base(): string {
  return process.env.BILLING_URL!.trim().replace(/\/$/, "");
}

/** A one-hour link to the billing service's page for this organization. */
export function billingLink(input: { organizationId: string; email: string; name: string }): string {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = createHmac("sha256", process.env.BILLING_LINK_SECRET!.trim())
    .update(`${input.organizationId}|${input.email}|${input.name}|${exp}`)
    .digest("hex");
  const q = new URLSearchParams({ org: input.organizationId, email: input.email, name: input.name, exp: String(exp), sig });
  return `${base()}/checkout?${q}`;
}

export type PlanSummary = {
  label: string;
  kind: string;
  status: string;
  sitesPerClient: number | null;
  slotsPerClient: number | null;
  runs: { included: number | null; used: number; periodEnd: string | null };
  prepaidCents: number;
};

/** The organization's plan as billing sees it; null when billing can't be reached. */
export async function planSummary(organizationId: string): Promise<PlanSummary | null> {
  const token = process.env.BILLING_TOKEN?.trim();
  if (!token) return null;
  try {
    const res = await fetch(`${base()}/v1/orgs/${organizationId}/entitlements`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? ((await res.json()) as PlanSummary) : null;
  } catch {
    return null;
  }
}
