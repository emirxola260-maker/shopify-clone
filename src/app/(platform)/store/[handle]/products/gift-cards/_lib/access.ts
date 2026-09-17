import "server-only";
import { storeAllows } from "@/server/session";

/**
 * What the current staff member may do on the gift card screens. Only decides which controls are
 * shown; every server action re-checks its own permission.
 * - canWrite: issue, edit, deactivate, adjust, resend, create gift card products (products:write)
 * - canPickCustomers: search the store's customers to attach one (products:write + customers:read)
 * - canManageSettings: the store-level "Accept gift cards at checkout" switch (settings:write)
 */
export async function giftCardPermissions(handle: string) {
  const [canWrite, canPickCustomers, canManageSettings] = await Promise.all([
    storeAllows(handle, { products: ["write"] }),
    storeAllows(handle, { products: ["write"], customers: ["read"] }),
    storeAllows(handle, { settings: ["write"] }),
  ]);
  return { canWrite, canPickCustomers, canManageSettings };
}
