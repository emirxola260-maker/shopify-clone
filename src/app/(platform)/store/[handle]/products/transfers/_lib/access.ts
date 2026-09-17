import "server-only";
import { AuthError, requireStore } from "@/server/session";

/**
 * What the current staff member may do on the transfer screens. The list and the transfer page are
 * gated on `products: ["read"]` — a warehouse worker should be able to look up what is on its way —
 * but every action on them is a write, so the header and the receive panel need to know whether to
 * render at all. Only decides what is shown; every server action re-checks `products: ["write"]`.
 *
 * The same helper the orders and gift card screens use (orders/_lib/access.ts,
 * products/gift-cards/_lib/access.ts), for the same reason.
 */
export async function transferPermissions(handle: string): Promise<{ canWrite: boolean }> {
  try {
    await requireStore(handle, { products: ["write"] });
    return { canWrite: true };
  } catch (e) {
    if (e instanceof AuthError) return { canWrite: false };
    throw e;
  }
}
