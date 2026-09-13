/**
 * Host resolution shared by proxy.ts and server code.
 * Platform (admin) lives on ROOT_DOMAIN; storefronts on {handle}.ROOT_DOMAIN or custom domains.
 */
export const ROOT_DOMAIN = (process.env.ROOT_DOMAIN ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "localhost:3000").toLowerCase();

const rootHost = ROOT_DOMAIN.split(":")[0];

export type HostKind =
  | { kind: "platform" }
  | { kind: "store-subdomain"; handle: string }
  | { kind: "custom-domain"; host: string };

export function classifyHost(hostHeader: string | null): HostKind {
  const host = (hostHeader ?? "").toLowerCase().split(":")[0];
  if (!host || host === rootHost || host === `www.${rootHost}`) return { kind: "platform" };

  // Vercel preview URLs never carry a store
  if (host.endsWith(".vercel.app")) return { kind: "platform" };

  if (host.endsWith(`.${rootHost}`)) {
    const handle = host.slice(0, -(rootHost.length + 1));
    if (handle && !handle.includes(".")) return { kind: "store-subdomain", handle };
    return { kind: "platform" };
  }
  return { kind: "custom-domain", host };
}

export function storefrontUrl(handle: string, path = "/") {
  const proto = ROOT_DOMAIN.startsWith("localhost") || ROOT_DOMAIN.startsWith("127.") ? "http" : "https";
  return `${proto}://${handle}.${ROOT_DOMAIN}${path}`;
}

export function platformUrl(path = "/") {
  const proto = ROOT_DOMAIN.startsWith("localhost") || ROOT_DOMAIN.startsWith("127.") ? "http" : "https";
  return `${proto}://${ROOT_DOMAIN}${path}`;
}
