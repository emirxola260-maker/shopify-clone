import "server-only";
import { notFound, redirect } from "next/navigation";
import { getRedirect } from "./queries";

/**
 * What to do with a storefront path that has nothing behind it: follow the store's URL redirect
 * when one exists (a moved product, an old campaign link), otherwise show the 404 page. Paths are
 * matched without their query string, which is carried over to the new address.
 */
export async function redirectOrNotFound(storeId: string, base: string, path: string, search = ""): Promise<never> {
  const target = await getRedirect(storeId, path);
  if (!target) notFound();
  // a path on this store keeps the storefront's prefix (/s/{handle} in path mode)
  const to = target.startsWith("/") ? `${base}${target}` : target;
  redirect(search && to.startsWith("/") && !to.includes("?") ? `${to}${search}` : to);
}
