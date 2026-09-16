import { storefrontLock } from "@/server/storefront/lock";
import type { StorefrontContext } from "@/server/storefront/context";
import { RenderTemplate } from "@/storefront/render";

/**
 * What a closed store serves in place of any of its pages. Rendered instead of the page, never
 * alongside it, so nothing of the store reaches a visitor who hasn't got the password.
 */
export async function PasswordCurtain({ sf }: { sf: StorefrontContext }) {
  const lock = await storefrontLock(sf.store.id);
  return <RenderTemplate kind="PASSWORD" sf={sf} page={{ password: { message: lock.message } }} />;
}
