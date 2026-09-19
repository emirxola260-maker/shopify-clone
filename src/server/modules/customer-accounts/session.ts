import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { Prisma, type Customer, type CustomerAccountsSetting } from "@/generated/prisma/client";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { classifyHost } from "@/lib/hosts";
import { getStoreByDomain, getStoreByHandle } from "@/server/modules/stores";
import { findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { kickJobs } from "@/server/jobs/kick";
import { enqueueEmailOnce } from "@/server/modules/notifications/enqueue";
import { syncCheckoutCustomer } from "@/server/modules/checkout";
import { mergeCartsForCustomer } from "@/server/modules/cart";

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
    // Which customer this proven address is, decided by `lower("email") = $1` — the expression the
    // unique index behind it is built on, never Prisma's `mode: "insensitive"`. That compiles to
    // ILIKE with the *searched* address as the pattern, and `_` and `%` are ordinary, deliverable
    // characters in a local part: verifying `j_hn@example.com` would claim the store's
    // `john@example.com` — their orders, their addresses — and `findFirst` would not even say which
    // lookalike it picked. This is an authorization decision; it does not get a pattern match.
    const matchId = await findCustomerIdByEmail(db, storeId, email);
    // the full row by id, the way findOrCreateCustomer re-reads it (orders/core.ts). A row deleted
    // between the two statements simply falls through to the create below.
    const byEmail = matchId ? await db.customer.findUnique({ where: { id: matchId } }) : null;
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
      // The welcome email, armed in the transaction that creates the account so the two commit
      // together. This branch is the only one that creates a customer from a sign-in — every later
      // sign-in finds them by user link or by email above — so "welcomed once" follows from that
      // and not from the key; the key is what stops two tabs racing here from mailing twice.
      await enqueueEmailOnce(tx, { kind: "CUSTOMER_WELCOME", customerId: created.id }, { storeId, uniqueKey: `customer-welcome:${created.id}` });
      return created;
    });
    // a page render is not a queue drain, so ask for one: the welcome should land while they are
    // still on the store, not at the next cron
    kickJobs();
    return { status: "SIGNED_IN", customer, created: true, session };
  } catch (e) {
    // a parallel request (another tab, a prefetch) linked or created the customer first
    if (!isUniqueViolation(e)) throw e;
    const winner = await db.customer.findFirst({ where: { storeId, userId: user.id } });
    if (!winner) throw e;
    return winner.state === "DISABLED" ? { status: "CUSTOMER_DISABLED" } : { status: "SIGNED_IN", customer: winner, created: false, session };
  }
});

/**
 * One cart per store per browser, under the name src/storefront/actions.ts writes it with and
 * src/storefront/checkout-actions.ts reads it by. Repeated rather than imported because both of
 * those are "use server" action files, and importing one here would drag the whole action surface
 * into every page that only wants to know who is logged in.
 */
const cartCookieName = (storeId: string) => `cart_${storeId}`;

/**
 * Logging out takes the cart's link to the customer with it.
 *
 * `Cart.customerId` is what the checkout's "accounts required" guard reads (`assertReadyToPay` in
 * src/server/modules/checkout/snapshot.ts) — not whether a session is live. So a cart left linked
 * means a buyer who logged in once and logged out again can still complete the order with nothing
 * but the surviving cart cookie, which is the whole point of the setting defeated. Independently of
 * that setting it is also just wrong: the next person at a shared browser would inherit the
 * previous shopper's email, address and customer-only prices.
 *
 * The unlink goes through `syncCheckoutCustomer(…, null)` rather than its own `cart.update`, so
 * this stays one implementation of one rule: that branch clears the link *and* retires the open
 * card payment, which matters because an intent frozen at the logged-in price (a customer-only
 * discount, say) must not stay payable once the discount no longer applies.
 */
async function unlinkCartOnLogout() {
  const store = await storeForRequestHost();
  if (!store) return;
  const cartId = (await cookies()).get(cartCookieName(store.id))?.value;
  if (!cartId) return;
  await syncCheckoutCustomer(store.id, cartId, null);
}

/**
 * Logging in brings the customer's cart with them.
 *
 * Two things, in this order. The cart this browser is holding takes in the lines of the most recent
 * other cart of theirs (`mergeCartsForCustomer`), so a cart started on a phone is here on the
 * laptop; then that cart is linked to the customer. `syncCheckoutCustomer` is the only thing that
 * writes `Cart.customerId`, and until now the checkout page was the only caller that linked one —
 * so linking at login is what lets a *later* login, in a third browser, find this cart at all.
 *
 * What this is not: a customer-keyed cart. Clearing the cookie still loses the cart, because there
 * is nothing left to merge *into* — the merge never adopts the other cart wholesale, it only folds
 * lines into the one in front of the shopper.
 *
 * Never throws. By the time this runs the person is signed in — the Better Auth session exists and
 * `recordCustomerLogin` has said so — and telling them the login failed would send them back to a
 * code that has already been spent. A cart that did not follow them is a cart they re-add to; the
 * checkout page links it either way.
 *
 * It is called from the login Server Action and from nowhere else, deliberately: it moves stock and
 * money (the losing cart's reservations and gift card holds go back), which is exactly what the
 * comment on `endCustomerSession` says a page render may never do. `recordCustomerLogin` is reached
 * from renders through `resolveCustomer`, so this must not live there.
 *
 * It answers what the merge did — null when there was no cookie cart, nothing to fold, or the fold
 * failed. The login action ignores it; it is what lets a test see that logging in actually merged
 * something rather than that the function returned quietly.
 */
export async function adoptCartOnLogin(storeId: string, customer: { id: string; email: string | null }) {
  let cartId: string | null = null;
  try {
    cartId = (await cookies()).get(cartCookieName(storeId))?.value ?? null;
    if (!cartId) return null;
    const merged = await mergeCartsForCustomer(storeId, cartId, customer.id);
    await syncCheckoutCustomer(storeId, cartId, { id: customer.id, email: customer.email });
    return merged;
  } catch (e) {
    // the swallow is the point (see above); the ids are what makes it findable afterwards, and the
    // merge itself logs which cart it stopped on
    console.error("[customer-accounts] could not bring the customer's cart across", { storeId, cartId, customerId: customer.id }, e);
    return null;
  }
}

/**
 * End the current Better Auth session. Cookies are only cleared in Server Actions and Route Handlers.
 *
 * `unlinkCart` is opt-in, and only the logout button passes it. The unlink is not a read: it clears
 * `Cart.customerId`, cancels the checkout's open Stripe PaymentIntent and releases the stock
 * reservations and gift card holds behind it. That is exactly right when a shopper pressed "log
 * out", and wrong for the other two callers of this function — `getStorefrontCustomer` runs during
 * a page render (a GET, and a `cache()`d read at that) whenever it meets a disabled customer, and
 * `recordCustomerLogin` runs on a login that failed. Neither may move money, and neither may fail a
 * render: without the flag this function's only effect is the sign-out, which is what it was before.
 *
 * With the flag, the cart is unlinked *before* the sign-out, not after: the residue this closes is a
 * cart that outlives its session, and doing it the other way round would leave exactly that behind
 * whenever the unlink failed. A failure there is allowed to reach the caller — a logout that says it
 * did not work is better than one that half worked and left the "accounts required" guard open.
 */
export async function endCustomerSession(opts: { unlinkCart?: boolean } = {}) {
  if (opts.unlinkCart) await unlinkCartOnLogout();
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
