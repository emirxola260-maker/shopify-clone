import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { Prisma, type Customer, type CustomerAccountsSetting } from "@/generated/prisma/client";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { classifyHost } from "@/lib/hosts";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";

/**
 * Customer sessions for storefront accounts.
 *
 * Customers log in with an emailed one-time code on the store's own host ({handle}.ROOT_DOMAIN or a
 * custom domain), so the Better Auth session cookie is host-only and never reaches another store or
 * the admin. A session is therefore only honoured for the store that owns the request host: the
 * platform host (staff sessions, /s/{handle} path mode) never resolves to a customer.
 *
 * Users are global (one Better Auth user per email); the store's Customer row is the account and
 * its email is the login. It is found by its linked user (while the customer still has that
 * user's email), else by email (only once the user has proven the address), and is created on
 * first login unless the store has turned customer accounts off. The admin customers service
 * disconnects the link when staff change or remove the email.
 */

type Session = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;

export type CustomerResolution =
  | { status: "SIGNED_IN"; customer: Customer; created: boolean; session: Session }
  /** no session, or the request isn't on this store's own host */
  | { status: "SIGNED_OUT" }
  /** the store disabled this customer */
  | { status: "CUSTOMER_DISABLED" }
  /** the store doesn't offer accounts and this person isn't a customer yet */
  | { status: "ACCOUNTS_DISABLED" }
  /** the session's email was never proven, so it can't claim the store's customer with that email */
  | { status: "UNVERIFIED" };

/** The store whose own host this request arrived on; null on the platform host. */
export const storeForRequestHost = cache(async () => {
  const kind = classifyHost((await headers()).get("host"));
  if (kind.kind === "store-subdomain") return getStoreByHandle(kind.handle);
  if (kind.kind === "custom-domain") return (await getStoreByDomain(kind.host))?.store ?? null;
  return null;
});

/** The store's customer accounts setting, read fresh (the storefront's store row is cached for hours). */
export const getCustomerAccountsSetting = cache(async (storeId: string): Promise<CustomerAccountsSetting> => {
  const store = await db.store.findUnique({ where: { id: storeId }, select: { customerAccounts: true } });
  return store?.customerAccounts ?? "DISABLED";
});

const splitName = (name: string | null | undefined) => {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0]!.slice(0, 100), lastName: null };
  return { firstName: parts[0]!.slice(0, 100), lastName: parts.slice(1).join(" ").slice(0, 100) };
};

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

const sameEmail = (a: string | null, b: string) => a !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Resolve (and on first use link or create) this store's customer for the current session. */
const resolveCustomer = cache(async (storeId: string): Promise<CustomerResolution> => {
  const hostStore = await storeForRequestHost();
  if (!hostStore || hostStore.id !== storeId) return { status: "SIGNED_OUT" };
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { status: "SIGNED_OUT" };
  const { user } = session;

  const linked = await db.customer.findFirst({ where: { storeId, userId: user.id } });
  if (linked) {
    if (sameEmail(linked.email, user.email)) return linked.state === "DISABLED" ? { status: "CUSTOMER_DISABLED" } : { status: "SIGNED_IN", customer: linked, created: false, session };
    // the login is the customer's email: once the store changed or removed it, this link no longer
    // counts (the admin disconnects it on edit; this covers links made before that)
    await db.customer.updateMany({ where: { id: linked.id, storeId, userId: user.id }, data: { userId: null, verifiedEmail: false } });
  }

  // Claiming the store's customer by email (its orders, addresses) needs proof the person owns the
  // address: an emailed code does that. A password account that never verified its email doesn't.
  if (!user.emailVerified) return { status: "UNVERIFIED" };
  const email = user.email.trim().toLowerCase();
  const now = new Date();

  try {
    const byEmail = await db.customer.findFirst({ where: { storeId, email: { equals: email, mode: "insensitive" } } });
    if (byEmail) {
      if (byEmail.state === "DISABLED") return { status: "CUSTOMER_DISABLED" };
      // user emails are unique, so a different user linked here no longer owns this address
      const customer = await db.customer.update({
        where: { id: byEmail.id },
        data: {
          userId: user.id,
          verifiedEmail: true,
          lastLoginAt: now,
          // logging in accepts a pending (or earlier declined) account invitation
          ...(byEmail.state === "INVITED" || byEmail.state === "DECLINED" ? { state: "ENABLED" as const } : {}),
        },
      });
      return { status: "SIGNED_IN", customer, created: false, session };
    }

    if ((await getCustomerAccountsSetting(storeId)) === "DISABLED") return { status: "ACCOUNTS_DISABLED" };
    const customer = await db.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: { storeId, userId: user.id, email, ...splitName(user.name), verifiedEmail: true, state: "ENABLED", lastLoginAt: now },
      });
      await tx.event.create({
        data: { storeId, subjectType: "CUSTOMER", subjectId: created.id, action: "account_created", message: "Customer created an account on the online store" },
      });
      return created;
    });
    return { status: "SIGNED_IN", customer, created: true, session };
  } catch (e) {
    // a parallel request (another tab, a prefetch) linked or created the customer first
    if (!isUniqueViolation(e)) throw e;
    const winner = await db.customer.findFirst({ where: { storeId, userId: user.id } });
    if (!winner) throw e;
    return winner.state === "DISABLED" ? { status: "CUSTOMER_DISABLED" } : { status: "SIGNED_IN", customer: winner, created: false, session };
  }
});

/** End the current Better Auth session. Cookies are only cleared in Server Actions and Route Handlers. */
export async function endCustomerSession() {
  try {
    await auth.api.signOut({ headers: await headers() });
  } catch {
    // no session to end, or it was already gone
  }
}

/**
 * The store's customer for the current request (cached per request), or null when signed out.
 * A disabled customer can't use their account: the session is ended and null returned.
 */
export const getStorefrontCustomer = cache(async (storeId: string): Promise<Customer | null> => {
  const resolved = await resolveCustomer(storeId);
  if (resolved.status === "SIGNED_IN") return resolved.customer;
  if (resolved.status === "CUSTOMER_DISABLED") await endCustomerSession();
  return null;
});

export type LoginOutcome = { ok: true; customer: Customer } | { ok: false; reason: Exclude<CustomerResolution["status"], "SIGNED_IN"> };

/**
 * Right after a code sign-in: link the session to the store's customer and record the login. Any
 * session that can't be used here (disabled customer, accounts off, unproven email) is ended.
 * Call from a Server Action so the session cookies are cleared with it.
 */
export async function recordCustomerLogin(storeId: string): Promise<LoginOutcome> {
  if ((await getCustomerAccountsSetting(storeId)) === "DISABLED") {
    await endCustomerSession();
    return { ok: false, reason: "ACCOUNTS_DISABLED" };
  }
  const resolved = await resolveCustomer(storeId);
  if (resolved.status !== "SIGNED_IN") {
    if (resolved.status !== "SIGNED_OUT") await endCustomerSession();
    return { ok: false, reason: resolved.status };
  }
  const customer = await db.customer.update({ where: { id: resolved.customer.id }, data: { lastLoginAt: new Date() } });
  return { ok: true, customer };
}
