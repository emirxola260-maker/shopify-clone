import "server-only";
import { notFound, redirect } from "next/navigation";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";
import { isLocked } from "@/server/storefront/lock";
import { primaryRedirect } from "@/server/storefront/domains";

export type StorefrontMode = "sub" | "path" | "domain";

export type StorefrontContext = {
  store: NonNullable<Awaited<ReturnType<typeof getStoreByHandle>>>;
  handle: string;
  mode: StorefrontMode;
  /** The {key} of the internal route: the store handle, or the custom domain's host. */
  key: string;
  /** Prefix for every storefront link: "" on subdomains/custom domains, "/s/{handle}" in path mode. */
  base: string;
};

export type StorefrontParams = { mode: string; key: string };

/**
 * Resolve the store for a storefront request from the internal /sf/{mode}/{key} params.
 *
 * Two things every storefront request has to settle first, and every page and generateMetadata
 * starts here: a store with a primary domain answers on that address, and a store with its password
 * page on answers nothing else. Both happen before a single query of the page's own runs. The
 * password page itself passes `allowLocked`.
 */
export async function resolveStorefront(params: Promise<StorefrontParams> | StorefrontParams, opts: { allowLocked?: boolean } = {}): Promise<StorefrontContext> {
  const ctx = await resolveStore(params);
  const elsewhere = await primaryRedirect(ctx.store.id, { mode: ctx.mode, key: ctx.key });
  if (elsewhere) redirect(elsewhere);
  if (!opts.allowLocked && (await isLocked(ctx.store.id))) redirect(`${ctx.base}/password`);
  return ctx;
}

async function resolveStore(params: Promise<StorefrontParams> | StorefrontParams): Promise<StorefrontContext> {
  const { mode, key } = await params;
  if (mode === "sub" || mode === "path") {
    const store = await getStoreByHandle(key);
    if (!store) notFound();
    return { store, handle: key, key, mode, base: mode === "path" ? `/s/${key}` : "" };
  }
  if (mode === "domain") {
    const hit = await getStoreByDomain(decodeURIComponent(key));
    if (!hit) notFound();
    return { store: hit.store, handle: hit.handle, key: decodeURIComponent(key).toLowerCase(), mode, base: "" };
  }
  notFound();
}

export function href(ctx: Pick<StorefrontContext, "base">, path: string) {
  return `${ctx.base}${path.startsWith("/") ? path : `/${path}`}`;
}
