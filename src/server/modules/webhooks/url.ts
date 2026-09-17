import "server-only";
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import { UserError } from "@/lib/action";

/**
 * What a merchant is allowed to point an endpoint at.
 *
 * A webhook URL is a request our server makes on the merchant's behalf, so it is an SSRF hole
 * unless it is checked: the guard runs once when the endpoint is saved and again before every POST,
 * and refuses anything that resolves inside our own network.
 *
 * Residual risk, stated rather than hidden: Node's fetch can't be pinned to the address that was
 * checked, so a DNS rebind between this check and the connect still reaches an internal service.
 * Closing that needs a custom undici dispatcher and is deliberately deferred (Appendix M).
 */

const MAX_LENGTH = 2048;

/**
 * The two bypasses are unreachable in production rather than merely documented against: together
 * they disable this whole guard, and what a delivery reads back is shown in Settings › Webhooks,
 * so an operator who set them on a deployed instance would have a non-blind read-SSRF. The repo's
 * convention for a development-only affordance is this same NODE_ENV hard stop (see
 * src/app/(platform)/dev/mail/page.tsx).
 */
const flag = (name: string) => process.env.NODE_ENV !== "production" && (process.env[name] === "1" || process.env[name] === "true");

/** Development only: lets the local receiver in the e2e spec answer on http://127.0.0.1. */
export const allowsHttp = () => flag("WEBHOOK_ALLOW_HTTP");
export const allowsPrivateHosts = () => flag("WEBHOOK_ALLOW_PRIVATE_HOSTS");

export type HostLookup = (host: string) => Promise<string[]>;

const resolveHost: HostLookup = async (host) => {
  if (isIP(host)) return [host];
  const found = await dns.lookup(host, { all: true });
  return found.map((f) => f.address);
};

function ipv4Private(ip: string) {
  const [a, b] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast and reserved
  return false;
}

/**
 * The eight 16-bit groups of an IPv6 address, or null if it can't be read.
 *
 * Classifying an IPv6 address by its text is a trap: `new URL()` rewrites `::ffff:127.0.0.1` to
 * `::ffff:7f00:1`, so a check that only knows the dotted spelling of a v4-mapped address waves the
 * hex one through. Expanding to numbers first means every spelling of the same address is the same
 * eight numbers.
 */
function ipv6Groups(ip: string): number[] | null {
  let text = ip;
  // a trailing dotted quad (the ::ffff:127.0.0.1 form) is simply two more groups
  const dotted = text.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) {
    const octets = dotted[1].split(".").map(Number);
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    const pair = `${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
    text = `${text.slice(0, text.length - dotted[1].length)}${pair}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : []);
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  const groups = halves.length === 2 ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill(0), ...right] : left;
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return null;
  return groups;
}

/** The IPv4 address an IPv6 one carries, for the three prefixes that really carry one. */
function embeddedIpv4(groups: number[]): string | null {
  const dotted = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  const topEmpty = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
  if (topEmpty && groups[5] === 0xffff) return dotted; // ::ffff:0:0/96, v4-mapped — what a literal host becomes
  if (topEmpty && groups[5] === 0) return dotted; // ::/96, the old v4-compatible form (and ::1, and ::)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) return dotted; // 64:ff9b::/96, NAT64
  return null;
}

/** True for anything that isn't a public internet address. */
export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return ipv4Private(ip);
  if (version !== 6) return true; // not an address at all: refuse rather than guess
  const groups = ipv6Groups(ip.toLowerCase().replace(/^\[|\]$/g, ""));
  if (!groups) return true; // unreadable: refuse rather than guess
  // IPv4 carried inside IPv6 is still that IPv4 address, and node's fetch really connects through it
  const carried = embeddedIpv4(groups);
  if (carried) return ipv4Private(carried);
  const head = groups[0];
  if ((head & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((head & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((head & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

/**
 * Check an endpoint URL and return it normalized. Throws UserError with a reason the merchant can
 * act on. `lookup` is injectable so the unit tests can decide what a host resolves to.
 */
export async function assertDeliverableUrl(raw: string, lookup: HostLookup = resolveHost): Promise<string> {
  const value = raw.trim();
  if (!value) throw new UserError("Enter the URL Shopcraft should POST to");
  if (value.length > MAX_LENGTH) throw new UserError(`That URL is longer than ${MAX_LENGTH} characters`);

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UserError("Enter a full URL, like https://example.com/webhooks/shopcraft");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UserError("Endpoints must be http or https");
  if (url.protocol === "http:" && !allowsHttp()) throw new UserError("Endpoints must use https");
  if (url.username || url.password) throw new UserError("Leave the username and password out of the URL; the signature is the only credential");
  if (url.hash) throw new UserError("Leave the # fragment off the URL");
  if (url.port && !allowsHttp()) throw new UserError("Use the standard port (443) so the endpoint is reachable from anywhere");

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new UserError("Enter a full URL, like https://example.com/webhooks/shopcraft");

  if (!allowsPrivateHosts()) {
    let addresses: string[];
    try {
      addresses = await lookup(host);
    } catch {
      throw new UserError(`${host} doesn't resolve. Check the address, then try again.`);
    }
    if (!addresses.length) throw new UserError(`${host} doesn't resolve. Check the address, then try again.`);
    if (addresses.some(isPrivateAddress)) throw new UserError(`${host} resolves to a private address. Endpoints have to be reachable from the internet.`);
  }

  return url.toString();
}
