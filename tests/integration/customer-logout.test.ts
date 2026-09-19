import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Logging out of a storefront account has to unlink the cart, not just end the session.
 *
 * The reason is the guard group 1 added: `assertReadyToPay` refuses a checkout on a store with
 * `customerAccounts: "REQUIRED"` when `Cart.customerId` is null. It reads the cart, not the
 * session — which is the right thing to read, because the payment actions need nothing but the
 * cart cookie — so a cart that stays linked after logout is a cart that can still be paid for by
 * someone with no session at all. These cases pin that, and pin what must *not* be swept up with
 * it: another store's cart, another visitor's cart, and a cart that has already become an order.
 */

// a storefront page load triggers store-wide housekeeping; keep it out of the test database run
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

/**
 * The request: a Host header (which store's own host this is) and the cart cookie for it. Both are
 * what a real storefront request carries and nothing here is taken from a caller's argument, so a
 * test that sets the wrong host is testing the same thing the visitor's browser decides.
 */
const request = vi.hoisted(() => ({ host: "" as string, cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(request.host ? { host: request.host } : {}),
  cookies: async () => ({ get: (name: string) => (request.cookies.has(name) ? { name, value: request.cookies.get(name)! } : undefined) }),
}));

/**
 * Better Auth needs a real session store; only the fact that the sign-out happened matters to the
 * logout cases, and only who is signed in to the sign-in one at the bottom of this file.
 */
const signOut = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const signedIn = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; emailVerified: boolean } }));
vi.mock("@/server/auth", () => ({ auth: { api: { signOut, getSession: async () => (signedIn.user ? { user: signedIn.user } : null) } } }));

/**
 * The local environment has empty Stripe keys, so `stripeConfigured()` is false and the half of the
 * logout that retires the cart's open card payment is skipped twice over. Stubbed here so that half
 * is reachable: `status` is what the intent reports, `cancelled` is what was asked to be cancelled.
 */
const stripe = vi.hoisted(() => ({ status: "requires_payment_method", cancelled: [] as string[] }));
vi.mock("@/server/payments/stripe", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  stripeConfigured: () => true,
  getStripe: () => ({
    paymentIntents: {
      retrieve: async (id: string) => ({ id, status: stripe.status }),
      cancel: async (id: string) => {
        stripe.cancelled.push(id);
        return { id, status: "canceled" };
      },
    },
  }),
}));

/** getStoreByHandle/getStoreByDomain are "use cache" functions, which throw outside Next. */
const storesByHandle = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/server/modules/stores", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStoreByHandle: async (handle: string) => storesByHandle.get(handle) ?? null,
  getStoreByDomain: async () => null,
}));

import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { endCustomerSession, getStorefrontCustomer } from "@/server/modules/customer-accounts/session";
import { createTestStore } from "../support/fixtures";

/** ROOT_DOMAIN under vitest (see vitest.config.ts), so this is the store's own subdomain host. */
const ROOT = "localhost:3000";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
let handle: string;
let otherHandle: string;

async function registerStore(store: { id: string }) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: store.id }, select: { slug: true } });
  storesByHandle.set(org.slug, store);
  return org.slug;
}

beforeAll(async () => {
  ctx = await createTestStore("Logout store");
  other = await createTestStore("Other logout store");
  handle = await registerStore(ctx.store);
  otherHandle = await registerStore(other.store);
});

/** Better Auth users are global, so the sign-in cases take their rows away themselves. */
const userIds: string[] = [];

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  await db.user.deleteMany({ where: { id: { in: userIds } } });
});

afterEach(() => {
  request.host = "";
  request.cookies.clear();
  signedIn.user = null;
  signOut.mockClear();
  stripe.cancelled.length = 0;
});

async function makeCustomer(storeId: string, email: string) {
  return db.customer.create({ data: { storeId, email, verifiedEmail: true, state: "ENABLED" }, select: { id: true } });
}

async function makeCart(storeId: string, customerId: string | null, over: { status?: "ACTIVE" | "COMPLETED" } = {}) {
  return db.cart.create({ data: { storeId, customerId, email: "buyer@example.com", currencyCode: "USD", status: over.status ?? "ACTIVE" }, select: { id: true } });
}

const linkOf = async (cartId: string) => (await db.cart.findUniqueOrThrow({ where: { id: cartId }, select: { customerId: true } })).customerId;

describe("endCustomerSession", () => {
  it("unlinks the cart the visitor carries on this store's host", async () => {
    const customer = await makeCustomer(ctx.store.id, "one@example.com");
    const cart = await makeCart(ctx.store.id, customer.id);
    request.host = `${handle}.${ROOT}`;
    request.cookies.set(`cart_${ctx.store.id}`, cart.id);

    await endCustomerSession({ unlinkCart: true });

    // this is what the "accounts required" guard reads, and the whole reason the unlink exists
    expect(await linkOf(cart.id)).toBeNull();
    expect(signOut).toHaveBeenCalledTimes(1);
    // the cart itself survives: logging out empties nobody's basket
    expect(await db.cart.findUnique({ where: { id: cart.id }, select: { id: true } })).not.toBeNull();
  });

  it("leaves the same customer's cart on a different store alone", async () => {
    const mine = await makeCustomer(ctx.store.id, "two@example.com");
    const theirs = await makeCustomer(other.store.id, "two@example.com");
    const here = await makeCart(ctx.store.id, mine.id);
    const there = await makeCart(other.store.id, theirs.id);
    request.host = `${handle}.${ROOT}`;
    // a browser can hold a cart cookie per store; only the host's own may be touched
    request.cookies.set(`cart_${ctx.store.id}`, here.id);
    request.cookies.set(`cart_${other.store.id}`, there.id);

    await endCustomerSession({ unlinkCart: true });

    expect(await linkOf(here.id)).toBeNull();
    expect(await linkOf(there.id)).toBe(theirs.id);
  });

  it("touches no cart but the one in this visitor's cookie", async () => {
    const customer = await makeCustomer(ctx.store.id, "three@example.com");
    const mine = await makeCart(ctx.store.id, customer.id);
    const somebodyElses = await makeCart(ctx.store.id, customer.id);
    request.host = `${handle}.${ROOT}`;
    request.cookies.set(`cart_${ctx.store.id}`, mine.id);

    await endCustomerSession({ unlinkCart: true });

    expect(await linkOf(mine.id)).toBeNull();
    expect(await linkOf(somebodyElses.id)).toBe(customer.id);
  });

  it("never unlinks a cart that has already become an order", async () => {
    const customer = await makeCustomer(ctx.store.id, "four@example.com");
    const completed = await makeCart(ctx.store.id, customer.id, { status: "COMPLETED" });
    request.host = `${handle}.${ROOT}`;
    request.cookies.set(`cart_${ctx.store.id}`, completed.id);

    await endCustomerSession({ unlinkCart: true });

    // the order's own customer link is read back from here; clearing it would orphan a placed order
    expect(await linkOf(completed.id)).toBe(customer.id);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("still ends the session when there is no cart cookie, and when the host is not a store's", async () => {
    request.host = `${handle}.${ROOT}`;
    await endCustomerSession({ unlinkCart: true });
    expect(signOut).toHaveBeenCalledTimes(1);

    // the platform host: a staff login, with no storefront cart of any kind behind it
    const customer = await makeCustomer(ctx.store.id, "five@example.com");
    const cart = await makeCart(ctx.store.id, customer.id);
    request.host = ROOT;
    request.cookies.set(`cart_${ctx.store.id}`, cart.id);
    await endCustomerSession({ unlinkCart: true });
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(await linkOf(cart.id)).toBe(customer.id);
  });

  it("shrugs off a cart cookie that points at nothing", async () => {
    request.host = `${otherHandle}.${ROOT}`;
    request.cookies.set(`cart_${other.store.id}`, "not-a-cart-id");
    await expect(endCustomerSession({ unlinkCart: true })).resolves.toBeUndefined();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  /**
   * The unlink is opt-in for a reason. Two of this function's three callers are not the logout
   * button: getStorefrontCustomer ends the session from inside a `cache()`d read during a page
   * render whenever it meets a disabled customer, and recordCustomerLogin ends it on a failed
   * login. Neither may cancel a PaymentIntent or release stock from a GET, and neither may fail the
   * render if that call throws — so without the flag this function's only effect is the sign-out,
   * exactly as it was before the cart unlink existed.
   */
  it("does nothing to the cart unless the caller asks, so a render-time call stays a read", async () => {
    const customer = await makeCustomer(ctx.store.id, "six@example.com");
    const cart = await makeCart(ctx.store.id, customer.id);
    request.host = `${handle}.${ROOT}`;
    request.cookies.set(`cart_${ctx.store.id}`, cart.id);

    await endCustomerSession();

    expect(await linkOf(cart.id)).toBe(customer.id);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  /**
   * The other half of what the logout does, and the delicate one: the cart's open card payment is
   * retired with it. An intent frozen at the logged-in price (a customer-only discount, say) must
   * not stay payable once the buyer is no longer that customer, and the stock reservations and gift
   * card holds behind it go back. Unreachable without a Stripe stub — the local environment has
   * empty keys, so `stripeConfigured()` is false and the whole branch is skipped.
   */
  it("cancels the cart's open card payment and gives its reservations back", async () => {
    const customer = await makeCustomer(ctx.store.id, "seven@example.com");
    const cart = await makeCart(ctx.store.id, customer.id);
    await db.cart.update({ where: { id: cart.id }, data: { stripePaymentIntentId: "pi_logout_test" } });
    const item = await db.inventoryItem.create({ data: { storeId: ctx.store.id } });
    const reservation = await db.inventoryReservation.create({
      data: { storeId: ctx.store.id, inventoryItemId: item.id, locationId: ctx.location.id, cartId: cart.id, quantity: 1, expiresAt: new Date(Date.now() + 30 * 60_000) },
      select: { id: true },
    });
    // a reservation holds stock out of `available` and into `reserved`; releasing it puts it back
    await db.inventoryLevel.create({ data: { storeId: ctx.store.id, inventoryItemId: item.id, locationId: ctx.location.id, available: 0, reserved: 1 } });

    stripe.status = "requires_payment_method";
    request.host = `${handle}.${ROOT}`;
    request.cookies.set(`cart_${ctx.store.id}`, cart.id);

    await endCustomerSession({ unlinkCart: true });

    expect(await linkOf(cart.id)).toBeNull();
    expect(stripe.cancelled).toEqual(["pi_logout_test"]);
    // the money half: the reservation behind the retired intent is released, not left to expire
    expect((await db.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id }, select: { releasedAt: true } })).releasedAt).not.toBeNull();
    expect(await db.inventoryLevel.findFirstOrThrow({ where: { inventoryItemId: item.id }, select: { available: true, reserved: true } })).toEqual({ available: 1, reserved: 0 });
  });
});

/**
 * The other end of the same session: signing in, where claiming the store's customer with your
 * address hands over that customer's orders, addresses and saved details.
 *
 * `resolveCustomer` proves `user.emailVerified` first, which is the right gate — but the lookup that
 * followed was Prisma's `{ equals, mode: "insensitive" }`, i.e. `"email" ILIKE $1` with the
 * *verified* address as the pattern. `_` and `%` are ordinary characters in a local part and are
 * deliverable at many providers, so verifying `j_hn@…` matched the store's `john@…` — and
 * `findFirst` has no `orderBy`, so with two lookalikes it did not even say which one it picked.
 * That is an authorization decision made by a pattern match, the one thing `src/server/auth.ts` and
 * `customers/mutations.ts` both write down as never to do.
 *
 * It lives in this file because these are the mocks it needs: a Host header, a session, and a store
 * registered under its own handle.
 */
describe("signing in to a store that holds a lookalike address", () => {
  /** A verified Better Auth user, the way an emailed sign-in code leaves one. */
  async function signIn(email: string, name: string) {
    const id = randomUUID();
    await db.user.create({ data: { id, name, email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() } });
    userIds.push(id);
    request.host = `${handle}.${ROOT}`;
    signedIn.user = { id, email, name, emailVerified: true };
    return id;
  }

  it("gives the lookalike their own customer and leaves the real one unclaimed", async () => {
    // unique per run: the user table is global and its email is unique, unlike the store's customers
    const run = randomUUID().slice(0, 8);
    const theirs = await makeCustomer(ctx.store.id, `john-${run}@example.com`);
    const userId = await signIn(`j_hn-${run}@example.com`, "Jhn Doe");

    const customer = await getStorefrontCustomer(ctx.store.id);

    expect(customer?.email).toBe(`j_hn-${run}@example.com`);
    expect(customer?.id).not.toBe(theirs.id);
    expect(customer?.userId).toBe(userId);
    // the person whose address it really is keeps their row: nothing was linked to it and no login
    // was recorded against it
    expect(await db.customer.findUniqueOrThrow({ where: { id: theirs.id }, select: { userId: true, lastLoginAt: true } })).toEqual({ userId: null, lastLoginAt: null });
  });

  it("still claims the customer whose address differs only in case", async () => {
    const run = randomUUID().slice(0, 8);
    const theirs = await makeCustomer(ctx.store.id, `ada-${run}@example.com`);
    const userId = await signIn(`Ada-${run}@Example.com`, "Ada Lovelace");

    const customer = await getStorefrontCustomer(ctx.store.id);

    // the fold is what a customer signing in with the address staff typed in mixed case relies on
    expect(customer?.id).toBe(theirs.id);
    expect(customer?.userId).toBe(userId);
    expect(customer?.verifiedEmail).toBe(true);
  });
});
