import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Logging in brings the customer's other cart with it (Appendix V, `cart-merge-on-login`).
 *
 * `tests/integration/checkout.test.ts` drives `mergeCartsForCustomer` directly, which proves the
 * fold. This file drives the thing the storefront actually calls — `adoptCartOnLogin`, the one
 * production caller — because everything between the login action and the merge is cookie reading
 * and argument order, and a mistake in either would ship the feature dead with a green board: the
 * merge's own cases would still pass, and so would both customer-account Playwright specs.
 *
 * The twin of tests/integration/customer-logout.test.ts, and mocked the same way.
 */

// a storefront page load triggers store-wide housekeeping; keep it out of the test database run
vi.mock("@/server/modules/checkout/maintenance", async (importOriginal) => ({ ...(await importOriginal<object>()), maybeRunCheckoutMaintenance: vi.fn() }));

/** The browser's cookie jar: one cart cookie per store, exactly as the storefront writes them. */
const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (request.cookies.has(name) ? { name, value: request.cookies.get(name)! } : undefined) }),
}));

/** The session module reads Better Auth at import time; nothing here signs anybody in. */
vi.mock("@/server/auth", () => ({ auth: { api: { signOut: async () => ({ success: true }), getSession: async () => null } } }));

import { readFileSync } from "node:fs";
import { db } from "@/server/db";
import { adoptCartOnLogin } from "@/server/modules/customer-accounts/session";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Cart merge login");
});

afterAll(async () => {
  await ctx.cleanup();
});

afterEach(() => {
  request.cookies.clear();
  vi.restoreAllMocks();
});

async function makeVariant(title: string, available = 10) {
  const product = await db.product.create({ data: { storeId: storeId(), title, handle: `${title.toLowerCase().replace(/\W+/g, "-")}-${Date.now()}`, status: "ACTIVE", publishedAt: new Date() }, select: { id: true } });
  const item = await db.inventoryItem.create({ data: { storeId: storeId(), tracked: true }, select: { id: true } });
  await db.inventoryLevel.create({ data: { storeId: storeId(), inventoryItemId: item.id, locationId: ctx.location.id, available } });
  return db.productVariant.create({
    data: { storeId: storeId(), productId: product.id, title: "Default", price: 1500, inventoryItemId: item.id, inventoryPolicy: "DENY", position: 1 },
    select: { id: true },
  });
}

async function makeCart(lines: { variantId: string; quantity: number }[], over: { customerId?: string } = {}) {
  const cart = await db.cart.create({ data: { storeId: storeId(), currencyCode: "USD", customerId: over.customerId ?? null }, select: { id: true } });
  for (const l of lines) await db.cartLine.create({ data: { storeId: storeId(), cartId: cart.id, variantId: l.variantId, quantity: l.quantity } });
  return cart.id;
}

const linesOf = (cartId: string) => db.cartLine.findMany({ where: { cartId }, orderBy: { createdAt: "asc" }, select: { variantId: true, quantity: true } });

describe("adoptCartOnLogin", () => {
  it("folds the customer's other cart into the one in this browser's cookie, and links it", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "adopt@example.com" }, select: { id: true, email: true } });
    const a = await makeVariant("Lamp");
    const b = await makeVariant("Shade");
    const theirs = await makeCart([{ variantId: a.id, quantity: 2 }], { customerId: customer.id });
    const mine = await makeCart([{ variantId: b.id, quantity: 1 }]);
    request.cookies.set(`cart_${storeId()}`, mine);

    expect(await adoptCartOnLogin(storeId(), customer)).toEqual({ mergedCartId: theirs, linesMoved: 1 });

    const lines = await linesOf(mine);
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(
      expect.arrayContaining([
        { variantId: b.id, quantity: 1 },
        { variantId: a.id, quantity: 2 },
      ]),
    );
    // the link is the other half: until now only the checkout page wrote Cart.customerId, so a
    // third browser's login could never have found this cart at all
    expect((await db.cart.findUniqueOrThrow({ where: { id: mine } })).customerId).toBe(customer.id);
    expect((await db.cart.findUniqueOrThrow({ where: { id: theirs } })).status).toBe("MERGED");
  });

  it("does nothing at all without a cart cookie, and links without merging when there is nothing to fold", async () => {
    const away = await db.customer.create({ data: { storeId: storeId(), email: "no-cookie@example.com" }, select: { id: true, email: true } });
    const orphan = await makeCart([], { customerId: away.id });
    expect(await adoptCartOnLogin(storeId(), away)).toBeNull();
    // with no cart in front of the shopper there is nothing to fold into: their other cart is untouched
    expect((await db.cart.findUniqueOrThrow({ where: { id: orphan } })).status).toBe("ACTIVE");

    // and when the cookie cart is the customer's only cart: nothing merged, but it is now linked
    const fresh = await db.customer.create({ data: { storeId: storeId(), email: "first-login@example.com" }, select: { id: true, email: true } });
    const only = await makeCart([]);
    request.cookies.set(`cart_${storeId()}`, only);
    expect(await adoptCartOnLogin(storeId(), fresh)).toBeNull();
    expect((await db.cart.findUniqueOrThrow({ where: { id: only } })).customerId).toBe(fresh.id);
  });

  it("reads only this store's cart cookie", async () => {
    const elsewhere = await createTestStore("Another store's cart");
    try {
      const customer = await db.customer.create({ data: { storeId: storeId(), email: "one-store@example.com" }, select: { id: true, email: true } });
      const theirs = await makeCart([{ variantId: (await makeVariant("Hook")).id, quantity: 1 }], { customerId: customer.id });
      // a browser holds a cart cookie per store; this one is not ours
      request.cookies.set(`cart_${elsewhere.store.id}`, theirs);

      expect(await adoptCartOnLogin(storeId(), customer)).toBeNull();
      expect((await db.cart.findUniqueOrThrow({ where: { id: theirs } })).status).toBe("ACTIVE");
    } finally {
      await elsewhere.cleanup();
    }
  });

  it("never throws at the login: a failure is logged and the sign-in stands", async () => {
    const customer = await db.customer.create({ data: { storeId: storeId(), email: "boom@example.com" }, select: { id: true, email: true } });
    request.cookies.set(`cart_${storeId()}`, await makeCart([]));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db.cart, "findFirst").mockRejectedValueOnce(new Error("the database went away"));

    await expect(adoptCartOnLogin(storeId(), customer)).resolves.toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  /**
   * The cookie name is a literal in three files — the two "use server" action modules that write and
   * read it, and the session module, which repeats it rather than importing an action surface into
   * every page. Nothing but this makes them agree, and a merge that reads the wrong name is a merge
   * that silently never happens.
   */
  it("reads the cart cookie under the name the storefront writes it with", () => {
    const sources = ["src/storefront/actions.ts", "src/storefront/checkout-actions.ts", "src/server/modules/customer-accounts/session.ts"];
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), `${file} names the cart cookie differently`).toContain("`cart_${storeId}`");
    }
  });
});
