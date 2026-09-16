import "server-only";
import { AuthError } from "@/server/session";
import { GiftCardFieldError } from "@/server/modules/gift-cards/admin";
import { fail, guarded, UserError, type ActionResult } from "@/lib/action";

/**
 * Body wrapper for every gift card server action: guarded() turns user-facing errors (UserError,
 * failed membership/permission checks) into { ok: false }; this adds the fieldErrors of a
 * GiftCardFieldError and readable wording for an expired session. Anything else is rethrown. The
 * body must still call requireStore() with the action's permission.
 */
export async function giftCardAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  let fieldError: GiftCardFieldError | null = null;
  const result = await guarded(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GiftCardFieldError) fieldError = e;
      if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has expired. Log in again.");
      throw e;
    }
  });
  const fe = fieldError as GiftCardFieldError | null;
  if (!result.ok && fe) return fail(fe.message, fe.fieldErrors);
  return result;
}
