import "server-only";
import { storeAllows } from "@/server/session";

/**
 * What the current staff member may do on the transfer screens. The list and the transfer page are
 * gated on `products: ["read"]` — a warehouse worker should be able to look up what is on its way —
 * but every action on them is a write, so the header and the receive panel need to know whether to
 * render at all. Only decides what is shown; every server action re-checks `products: ["write"]`.
 *
 * The probe itself is `storeAllows` in src/server/session.ts, which the orders, gift card, customer
 * and campaign screens run too.
 */
export async function transferPermissions(handle: string): Promise<{ canWrite: boolean }> {
  return { canWrite: await storeAllows(handle, { products: ["write"] }) };
}
