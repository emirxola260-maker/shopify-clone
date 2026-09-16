import "server-only";
import { AuthError, requireStore } from "@/server/session";
import type { Permission } from "@/server/permissions";

async function allowed(handle: string, permission: Permission) {
  try {
    await requireStore(handle, permission);
    return true;
  } catch (e) {
    if (e instanceof AuthError) return false;
    throw e;
  }
}

/**
 * What the current staff member may do on the gift card screens. Only decides which controls are
 * shown; every server action re-checks its own permission.
 * - canWrite: issue, edit, deactivate, adjust, resend, create gift card products (products:write)
 * - canPickCustomers: search the store's customers to attach one (products:write + customers:read)
 * - canManageSettings: the store-level "Accept gift cards at checkout" switch (settings:write)
 */
export async function giftCardPermissions(handle: string) {
  const [canWrite, canPickCustomers, canManageSettings] = await Promise.all([
    allowed(handle, { products: ["write"] }),
    allowed(handle, { products: ["write"], customers: ["read"] }),
    allowed(handle, { settings: ["write"] }),
  ]);
  return { canWrite, canPickCustomers, canManageSettings };
}
