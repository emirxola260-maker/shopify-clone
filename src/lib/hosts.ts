/**
 * Host resolution shared by proxy.ts and server code.
 * Platform (admin) lives on ROOT_DOMAIN; storefronts on {handle}.ROOT_DOMAIN or custom domains.
 *
 * There is no safe default for this value. Guessing wrong does not fail: it makes the platform's
 * own host look like an unknown store's custom domain, and every page — /login included — renders
 * "this store is currently unavailable", with nothing in any log. So the fallback below is a
 * development convenience and production has to say what its root domain is.
 */

/** Matches .env.example; only ever used outside production. */
const DEV_ROOT_DOMAIN = "localhost:3210";

const configuredRootDomain = () => (process.env.ROOT_DOMAIN ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "").trim().toLowerCase() || null;

/**
 * The root domain, or a thrown error rather than a guess. Read per call, not captured at import:
 * a module-level throw would take down `next build` and the test suite along with the deployment
 * it is meant to protect, and this way the failure arrives at the request that needed the value.
 */
export function requireRootDomain(): string {
  const configured = configuredRootDomain();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("ROOT_DOMAIN is not set. Without it every request is classified as an unknown store and the platform renders the storefront's 404.");
  }
  return DEV_ROOT_DOMAIN;
}

/**
 * The same value for the modules that only build links from it. It keeps the development fallback
 * in every environment on purpose: a deployment missing ROOT_DOMAIN is refused at boot by
 * src/instrumentation.ts and at every request by `classifyHost`, so nothing reaches these links.
 */
export const ROOT_DOMAIN = configuredRootDomain() ?? DEV_ROOT_DOMAIN;

export type HostKind =
  | { kind: "platform" }
  | { kind: "store-subdomain"; handle: string }
  | { kind: "custom-domain"; host: string };

export function classifyHost(hostHeader: string | null): HostKind {
  const rootHost = requireRootDomain().split(":")[0];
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
