import "server-only";
import { redirect } from "next/navigation";
import type { Customer } from "@/generated/prisma/client";
import { storefrontUrl } from "@/lib/hosts";
import { resolveStorefront, type StorefrontContext, type StorefrontParams } from "@/server/storefront/context";
import { getCustomerAccountsSetting, getStorefrontCustomer } from "@/server/modules/customer-accounts";

export type AccountPath = "/account" | "/account/login" | "/account/addresses" | "/account/profile";

type Unavailable = { sf: StorefrontContext; available: false };

/**
 * Where an account page stands: the storefront, whether the store offers accounts, and the signed-in
 * customer. Accounts live on the store's own host, so path-mode visits (/s/{handle}/account on the
 * platform host, where staff sessions live) are sent to the store's subdomain.
 */
export async function accountContext(params: Promise<StorefrontParams>, path: AccountPath): Promise<Unavailable | { sf: StorefrontContext; available: true; customer: Customer | null }> {
  const sf = await resolveStorefront(params);
  if (sf.mode === "path") redirect(storefrontUrl(sf.handle, path));
  if ((await getCustomerAccountsSetting(sf.store.id)) === "DISABLED") return { sf, available: false };
  return { sf, available: true, customer: await getStorefrontCustomer(sf.store.id) };
}

/** Same as accountContext, but a signed-out visitor is sent to the login page (and back here after). */
export async function requireCustomer(params: Promise<StorefrontParams>, path: AccountPath, query = ""): Promise<Unavailable | { sf: StorefrontContext; available: true; customer: Customer }> {
  const ctx = await accountContext(params, path);
  if (!ctx.available) return ctx;
  if (!ctx.customer) redirect(`${ctx.sf.base}/account/login?next=${encodeURIComponent(`${ctx.sf.base}${path}${query}`)}`);
  return { ...ctx, customer: ctx.customer };
}

const ORIGIN = "http://storefront.invalid";

/** Where to go after logging in: a path on this storefront (never another site or the login page). */
export function safeNext(value: unknown, base: string) {
  const fallback = `${base}/account`;
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 1000) return fallback;
  let url: URL;
  try {
    url = new URL(value, ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== ORIGIN) return fallback;
  if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return fallback;
  if (url.pathname.startsWith(`${base}/account/login`)) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
