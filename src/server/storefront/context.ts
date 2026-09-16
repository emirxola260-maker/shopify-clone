import "server-only";
import { notFound, redirect } from "next/navigation";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";
import { isLocked } from "@/server/storefront/lock";

export type StorefrontMode = "sub" | "path" | "domain";

export type StorefrontContext = {
  store: NonNullable<Awaited<ReturnType<typeof getStoreByHandle>>>;
  handle: string;
  mode: StorefrontMode;
  /** Prefix for every storefront link: "" on subdomains/custom domains, "/s/{handle}" in path mode. */
  base: string;
};

export type StorefrontParams = { mode: string; key: string };

/**
 * Resolve the store for a storefront request from the internal /sf/{mode}/{key} params.
 *
 * A store with its password page on answers nothing else: every page and every generateMetadata
 * starts here, so one check sends the visitor to /password before a single query runs. The password
 * page itself passes `allowLocked`.
 */
export async function resolveStorefront(params: Promise<StorefrontParams> | StorefrontParams, opts: { allowLocked?: boolean } = {}): Promise<StorefrontContext> {
  const ctx = await resolveStore(params);
  if (!opts.allowLocked && (await isLocked(ctx.store.id))) redirect(`${ctx.base}/password`);
  return ctx;
}

async function resolveStore(params: Promise<StorefrontParams> | StorefrontParams): Promise<StorefrontContext> {
  const { mode, key } = await params;
  if (mode === "sub" || mode === "path") {
    const store = await getStoreByHandle(key);
    if (!store) notFound();
    return { store, handle: key, mode, base: mode === "path" ? `/s/${key}` : "" };
  }
  if (mode === "domain") {
    const hit = await getStoreByDomain(decodeURIComponent(key));
    if (!hit) notFound();
    return { store: hit.store, handle: hit.handle, mode, base: "" };
  }
  notFound();
}

export function href(ctx: Pick<StorefrontContext, "base">, path: string) {
  return `${ctx.base}${path.startsWith("/") ? path : `/${path}`}`;
}
