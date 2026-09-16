import "server-only";
import { AuthError, requireStore } from "@/server/session";
import { fail, guarded, UserError, type ActionResult } from "@/lib/action";

/**
 * Body wrapper for the online-store content actions (pages, blogs, posts, redirects). Every one of
 * them needs content:write; reads need content:read. guarded() turns user-facing errors into
 * { ok: false }, and an ended session gets wording that says what to do.
 */
export async function contentWriter(handle: string) {
  try {
    return await requireStore(handle, { content: ["write"] });
  } catch (e) {
    if (e instanceof AuthError && e.code === "UNAUTHENTICATED") throw new UserError("Your session has ended. Log in again to save your changes.");
    throw e;
  }
}

export async function contentAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  return guarded(fn);
}

export const notFoundResult = <T,>(what: string): ActionResult<T> => fail(`${what} not found`);
