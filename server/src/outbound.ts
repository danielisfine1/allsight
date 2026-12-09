// Requests the server makes to hosts a user typed (a site's own address for
// "Verify installation", an FTP server for the cPanel archive): only to
// public addresses, so a site set up as "localhost" or "10.0.0.5" can't make
// AllSight probe its own network. The name is resolved first and every
// address it has must be public. (A name that changes its answer between the
// check and the connection could still slip through; R2 pins the address.)

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// Two lists: Node's BlockList checks an IPv4 address against IPv6 rules too,
// so an IPv4-mapped rule (::ffff:0:0/96) in the same list would match every
// IPv4 address. IPv4-mapped IPv6 addresses are unwrapped and checked as IPv4.
const PRIVATE_V4 = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE_V4.addSubnet(address, bits, "ipv4");
const PRIVATE_V6 = new BlockList();
for (const [address, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) {
  PRIVATE_V6.addSubnet(address, bits, "ipv6");
}

export class OutboundError extends Error {}

const MAPPED_V4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (!family) return false;
  if (family === 4) return !PRIVATE_V4.check(ip, "ipv4");
  const mapped = MAPPED_V4.exec(ip);
  if (mapped) return isIP(mapped[1]!) === 4 && !PRIVATE_V4.check(mapped[1]!, "ipv4");
  // Any other IPv4-mapped form (::ffff:a00:5) is refused rather than parsed.
  if (/^::ffff:/i.test(ip)) return false;
  return !PRIVATE_V6.check(ip, "ipv6");
}

/** Throws OutboundError unless every address the host resolves to is public. */
export async function assertPublicHost(host: string): Promise<void> {
  const name = host.replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".internal") || name.endsWith(".local")) {
    throw new OutboundError(`${host} is not a public host.`);
  }
  let addresses: string[];
  if (isIP(name)) {
    addresses = [name];
  } else {
    try {
      addresses = (await lookup(name, { all: true })).map((a) => a.address);
    } catch {
      throw new OutboundError(`${host} doesn't resolve.`);
    }
  }
  if (!addresses.length || !addresses.every(isPublicAddress)) throw new OutboundError(`${host} is not a public host.`);
}

/** fetch() to public hosts only, without following redirects (callers decide where they may go). */
export const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  await assertPublicHost(url.hostname);
  return fetch(input, { ...init, redirect: "manual" });
};
