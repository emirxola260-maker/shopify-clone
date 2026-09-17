import "server-only";
import { headers } from "next/headers";
import { cache } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import type { Permission } from "@/server/permissions";

export class AuthError extends Error {
  // guarded() in src/lib/action.ts recognises auth failures by name and returns { ok: false }
  name = "AuthError";
  constructor(
    public code: "UNAUTHENTICATED" | "FORBIDDEN" | "NOT_FOUND",
    message?: string,
    /** FORBIDDEN because the user isn't a member of the store at all (not just missing a permission) */
    public notMember = false,
  ) {
    super(message ?? code);
  }
}

/** Current session (cached per request). */
export const getSession = cache(async () => {
  return auth.api.getSession({ headers: await headers() });
});

export async function requireUser() {
  const session = await getSession();
  if (!session) throw new AuthError("UNAUTHENTICATED");
  return session;
}

/** Page helper: redirect to login instead of throwing. */
export async function requireUserOrRedirect(next?: string) {
  const session = await getSession();
  if (!session) redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  return session;
}

/**
 * Resolve a store by handle, verify the current user is a member, and (optionally)
 * check a permission through Better Auth's organization access control.
 * Every Server Action and admin page goes through this.
 */
export const requireStore = cache(async (handle: string, permission?: Permission) => {
  const session = await requireUser();
  const organization = await db.organization.findUnique({
    where: { slug: handle },
    include: { store: true, members: { where: { userId: session.user.id }, take: 1 } },
  });
  if (!organization || !organization.store) throw new AuthError("NOT_FOUND", "Store not found");
  const member = organization.members[0];
  if (!member) throw new AuthError("FORBIDDEN", "You are not a member of this store", true);

  if (permission) {
    const result = await auth.api.hasPermission({
      headers: await headers(),
      body: { organizationId: organization.id, permissions: permission as Record<string, string[]> },
    });
    if (!result.success) throw new AuthError("FORBIDDEN", "You do not have permission to do this");
  }

  return { session, store: organization.store, organization, member };
});

/**
 * "May this staff member do that?", as a boolean — the probe every `_lib/access.ts` runs to decide
 * which controls a page draws. It is not an authorization boundary: each server action calls
 * `requireStore` with its own permission and refuses on its own. Anything that is not an AuthError
 * is a real failure and is rethrown, so a broken session never reads as a missing permission.
 */
export async function storeAllows(handle: string, permission: Permission): Promise<boolean> {
  try {
    await requireStore(handle, permission);
    return true;
  } catch (e) {
    if (e instanceof AuthError) return false;
    throw e;
  }
}

/** Page helper: same as requireStore but redirects/notFound instead of throwing. */
export async function requireStoreOrRedirect(handle: string, permission?: Permission) {
  try {
    return await requireStore(handle, permission);
  } catch (e) {
    if (e instanceof AuthError) {
      if (e.code === "UNAUTHENTICATED") redirect(`/login?next=${encodeURIComponent(`/store/${handle}`)}`);
      // a non-member can't open the store home either: sending them there would loop
      if (e.code === "NOT_FOUND" || e.notMember) redirect("/stores");
      redirect(`/store/${handle}?forbidden=1`);
    }
    throw e;
  }
}
