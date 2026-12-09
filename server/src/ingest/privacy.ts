// What AllSight keeps of a person's request (05 §4.3). A human's IP is
// personal data, so it is truncated before anything is stored: IPv4 to /24,
// IPv6 to /48. Their query string keeps only utm_* parameters (others often
// carry emails or session tokens), and their Referer only its origin (the AI
// platform's host is all the attribution needs). Crawler IPs are kept until
// verification decides: a verified crawler's IP is company infrastructure.

import { isIP } from "node:net";

/** The /24 (IPv4) or /48 (IPv6) network an address is in, as an address; null when it isn't one. */
export function truncateIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const address = ip.trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
  const family = isIP(address);
  if (family === 4) return address.replace(/\.\d+$/, ".0");
  if (family !== 6) return null;
  return `${expandIpv6(address).slice(0, 3).join(":")}::`;
}

function expandIpv6(address: string): string[] {
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // An embedded IPv4 tail (::1.2.3.4) counts as two groups; the /48 never reaches it.
  const groups = (parts: string[]) => parts.reduce((n, p) => n + (p.includes(".") ? 2 : 1), 0);
  const fill = tail === undefined ? [] : Array<string>(8 - groups(left) - groups(right)).fill("0");
  return [...left, ...fill, ...right].map((g) => (g.includes(".") ? g : g.replace(/^0+(?=.)/, "")));
}

/** A person's query string with only its utm_* parameters; null when none are left. */
export function humanQuery(query: string | null | undefined): string | null {
  if (!query) return null;
  const kept = query
    .split("&")
    .filter((pair) => /^utm_[a-z_]+=/i.test(pair))
    .join("&");
  return kept || null;
}

/** A person's Referer reduced to scheme and host; null when it isn't a URL. */
export function humanReferer(referer: string | null | undefined): string | null {
  if (!referer) return null;
  try {
    const url = new URL(referer);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.protocol}//${url.host}/`;
  } catch {
    return null;
  }
}
