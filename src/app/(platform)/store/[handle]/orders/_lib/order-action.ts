import "server-only";
import { AuthError } from "@/server/session";
import { OrderStatusError } from "@/lib/commerce/order-status";
import { guarded, UserError, type ActionResult } from "@/lib/action";

/**
 * Body wrapper for every orders server action: guarded() turns user-facing errors (UserError,
 * failed membership/permission checks) into { ok: false }; this adds readable wording for an
 * expired session and for status changes the order no longer allows. Anything else is rethrown.
 * The body must still call requireStore() with the action's permission.
 */
export function orderAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  return guarded(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has expired. Log in again.");
      if (e instanceof OrderStatusError) throw new UserError("This change isn't possible for the order's current status");
      throw e;
    }
  });
}
