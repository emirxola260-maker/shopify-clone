import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * An email address is compared with `=` on `lower("email")`, never with ILIKE.
 *
 * `_` and `%` are ordinary, deliverable characters in a local part, and Prisma's
 * `{ equals, mode: "insensitive" }` compiles to `"email" ILIKE $1` with the *searched* address as
 * the pattern — so `john_doe@example.com` matches a stored `johnadoe@example.com` and `a_b@…`
 * matches `axb@…`. It is a pattern match wearing the clothes of an equality test.
 *
 * Three surfaces are pinned here, each with the lookalike it used to match and the genuine
 * case-different spelling it must still match:
 *
 *  - `loadCheckoutContext` — the `appliesOncePerCustomer` read against `DiscountUsage`,
 *  - `placeOrder` — the same check re-run under the discount row lock,
 *  - `saveDraftOrder` — the customer a merchant's typing attaches to a draft.
 *
 * Both discount reads are fail-closed, so the symptom is a buyer wrongly told a discount "can only
 * be used once per customer"; the draft one hands a stranger's phone and tax exemption to the wrong
 * order. The fourth surface, a storefront sign-in claiming the store's customer with that address,
 * is an authorization decision and lives in `customer-logout.test.ts` beside the session mocks it
 * needs.
 *
 * Its own file, named for the item: `tests/integration/orders.test.ts` is the natural home of the
 * discount cases and is held by other builders in this wave.
 */

import { db } from "@/server/db";
import { loadCheckoutContext } from "@/server/modules/checkout/context";
import { redactCustomer } from "@/server/modules/customers";
import { listDraftOrders, saveDraftOrder } from "@/server/modules/draft-orders";
import { sendCustomerLoginCode } from "@/server/modules/notifications";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine } from "@/server/modules/orders/place";
import { saveProduct } from "@/server/modules/products";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
const storeId = () => ctx.store.id;

/** The address that redeemed the discount, and the two that must not be mistaken for it. */
const REDEEMER = "johnadoe@example.com";
/** Same address, typed differently: a fold must still find it. */
const REDEEMER_SHOUTED = "JohnADoe@example.com";
/** A different person. Under ILIKE the `_` matched the `a` above. */
const LOOKALIKE = "john_doe@example.com";

/** Only this file's login-code addresses, for the dev-mail sweep below. */
const LOGIN_ADDRESS = /^login-[a-z_]+@example\.com$/i;

let startedAt = 0;

beforeAll(async () => {
  startedAt = Date.now();
  ctx = await createTestStore("Email fold");
});

afterAll(async () => {
  // orders and drafts hang off the store, but DiscountUsage/Order are worth clearing explicitly
  await db.order.deleteMany({ where: { storeId: storeId() } });
  await db.draftOrder.deleteMany({ where: { storeId: storeId() } });
  await ctx.cleanup();
  // the login codes really were written to .data/mail; nothing else prunes it
  sweepDevMail(startedAt, (to) => to.some((address) => LOGIN_ADDRESS.test(address)));
});

// ───────────── fixtures ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 1000,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "CONTINUE",
  tracked: false,
  requiresShipping: true,
  weightGrams: 100,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Fold test item",
  handle: "",
  descriptionHtml: "",
  status: "ACTIVE",
  vendor: "",
  productType: "",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

let n = 0;
async function makeVariant() {
  const { id } = await saveProduct(storeId(), null, productInput({ title: `Fold item ${++n}`, variants: [variant({ inventory: [{ locationId: ctx.location.id, available: 50 }] })] }));
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

const line = (v: Variant): PlaceOrderLine => ({
  key: v.id,
  variantId: v.id,
  productId: v.productId,
  title: v.product.title,
  variantTitle: null,
  sku: v.sku,
  vendor: v.product.vendor,
  imageUrl: null,
  quantity: 1,
  unitPrice: v.price,
  discountedTotal: v.price,
  taxable: true,
  requiresShipping: true,
  weightGrams: 100,
  inventoryItemId: v.inventoryItemId,
  tracked: v.inventoryItem.tracked,
  inventoryPolicy: v.inventoryPolicy,
});

/** A once-per-customer order discount of 100 minor units, automatic so every cart is a candidate. */
async function makeDiscount(title: string) {
  return db.discount.create({
    data: {
      storeId: storeId(),
      title,
      method: "AUTOMATIC",
      type: "BASIC",
      discountClass: "ORDER",
      startsAt: new Date(Date.now() - 60_000),
      appliesOncePerCustomer: true,
      valueType: "FIXED_AMOUNT",
      amount: 100,
    },
    select: { id: true },
  });
}

/** An order for `email` carrying `discountId`, which is what writes the DiscountUsage row. */
async function order(email: string, discountId: string) {
  const v = await makeVariant();
  const input: PlaceOrderInput = {
    storeId: storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: null,
    billingAddress: null,
    lines: [line(v)],
    applications: [
      {
        index: 0,
        type: "AUTOMATIC",
        discountId,
        title: "Fold discount",
        code: null,
        discountClass: "ORDER",
        allocationMethod: "ACROSS",
        targetSelection: "ALL",
        targetType: "LINE_ITEM",
        valueType: "FIXED_AMOUNT",
        percentageBps: null,
        amount: 100,
      },
    ],
    allocations: [{ applicationIndex: 0, lineKey: v.id, amount: 100 }],
    shipping: null,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    notifyCustomer: false,
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

/** A cart with nothing in it: the once-per-customer read only needs the address on it. */
const cartFor = (email: string) => db.cart.create({ data: { storeId: storeId(), email, currencyCode: "USD", status: "ACTIVE" }, select: { id: true } });

const usedIn = async (cartId: string) => (await loadCheckoutContext(db, storeId(), cartId, new Date()))!.usedDiscountIds;

// ───────────── the discount a guest already redeemed ─────────────

describe("appliesOncePerCustomer, read at checkout", () => {
  it("offers the discount to a lookalike address and withholds it from the same one typed louder", async () => {
    const discount = await makeDiscount("Checkout fold");
    await order(REDEEMER, discount.id);

    // a different person whose local part happens to contain `_`: under ILIKE they inherited the
    // redemption and were refused a discount they had never used. `not.toContain`, not an empty
    // array: the fixtures here are store-wide AUTOMATIC discounts and every candidate in the store
    // is read, so what is under test is that *this* discount is not withheld from them, not that
    // nothing at all is — which would only hold while this case happened to run first.
    const lookalike = await cartFor(LOOKALIKE);
    expect(await usedIn(lookalike.id)).not.toContain(discount.id);

    // the same buyer, shift key down: a fold is still a fold
    const shouted = await cartFor(REDEEMER_SHOUTED);
    expect(await usedIn(shouted.id)).toContain(discount.id);
  });

  /**
   * The other half of the same predicate. A signed-in buyer is matched on `customerId`, and that
   * half must keep working with no address on the read at all — it is what still holds once a
   * customer's email has been redacted away.
   */
  it("still recognises a signed-in buyer by their customer id, with no address in the read", async () => {
    const discount = await makeDiscount("Signed-in fold");
    const placed = await order(REDEEMER, discount.id);
    const buyer = await db.customer.create({ data: { storeId: storeId(), email: "signed-in@example.com" }, select: { id: true } });
    await db.discountUsage.updateMany({ where: { storeId: storeId(), orderId: placed.orderId }, data: { customerId: buyer.id } });

    const cart = await db.cart.create({ data: { storeId: storeId(), customerId: buyer.id, currencyCode: "USD", status: "ACTIVE" }, select: { id: true } });
    expect(await usedIn(cart.id)).toContain(discount.id);
  });
});

describe("appliesOncePerCustomer, re-checked while the order is placed", () => {
  it("lets the lookalike through and still stops the second order from the same address", async () => {
    const discount = await makeDiscount("Placement fold");
    await order(REDEEMER, discount.id);

    // the whole point: placeOrder re-runs the check under the discount's row lock, and with
    // paymentTaken false a match is a hard refusal
    await expect(order(LOOKALIKE, discount.id)).resolves.toMatchObject({ orderId: expect.any(String) });
    await expect(order(REDEEMER_SHOUTED, discount.id)).rejects.toThrow(/can only be used once per customer/);
  });
});

// ───────────── the customer a draft order attaches ─────────────

describe("a draft order typed by hand", () => {
  it("attaches no customer for an address that only matches one as a pattern", async () => {
    const mine = await db.customer.create({ data: { storeId: storeId(), email: "axb@example.com", phone: "+15550100001", taxExempt: true }, select: { id: true } });

    const draft = await saveDraftOrder(storeId(), null, { lines: [{ custom: true, title: "Typed item", price: 500, quantity: 1, taxable: false, requiresShipping: false }], email: "a_b@example.com" }, null);
    const row = await db.draftOrder.findUniqueOrThrow({ where: { id: draft.id }, select: { customerId: true, email: true, phone: true, taxExempt: true } });

    // their phone and tax exemption would have come with them
    expect(row).toEqual({ customerId: null, email: "a_b@example.com", phone: null, taxExempt: false });

    // and the customer who really does own that address is still found, in any case
    const hers = await saveDraftOrder(storeId(), null, { lines: [{ custom: true, title: "Typed item", price: 500, quantity: 1, taxable: false, requiresShipping: false }], email: "AxB@Example.com" }, null);
    expect((await db.draftOrder.findUniqueOrThrow({ where: { id: hers.id }, select: { customerId: true } })).customerId).toBe(mine.id);
  });

  /**
   * The one line in this file that is not about the fold: the draft list's `customerName`, moved here
   * by the plan because the redaction item is not allowed to open this module. It is the same
   * fallback the orders list and the returns list make (`orders/queries.ts`, `orders/returns.ts`),
   * and it is here for the same reason — a redacted customer has no name and no address left, and
   * printing "No customer" for a row that plainly has an address on it is the thing to avoid.
   */
  it("names a redacted customer by the address the draft was typed with", async () => {
    const email = "drafted@example.com";
    const buyer = await db.customer.create({ data: { storeId: storeId(), email, firstName: "Dee", phone: "+15550100002" }, select: { id: true } });
    const draft = await saveDraftOrder(
      storeId(),
      null,
      { lines: [{ custom: true, title: "Typed item", price: 500, quantity: 1, taxable: false, requiresShipping: false }], email, customerId: buyer.id },
      null,
    );
    const listed = async () => (await listDraftOrders(storeId(), {})).rows.find((r) => r.id === draft.id);
    expect((await listed())!.customerName).toBe("Dee");

    await redactCustomer(storeId(), buyer.id, null);

    // the customer row survives with every name and the address emptied; the draft keeps the one it
    // was typed with, and that is the name to show
    expect((await db.customer.findUniqueOrThrow({ where: { id: buyer.id }, select: { email: true, firstName: true } }))).toEqual({ email: null, firstName: null });
    expect((await listed())!.customerName).toBe(email);
  });
});

// ───────────── whose delivery log a login code lands in ─────────────

describe("a storefront login code", () => {
  /**
   * `sendCustomerLoginCode` files its delivery row under whichever customer owns the address. Under
   * ILIKE a code sent to `j_hn@…` was filed against the store's `john@…` — the wrong person's mail
   * log, for a message about signing in, which is the one message it most matters not to misfile.
   * Nothing in the tree distinguished the two before this case: every other caller passes an address
   * that matches itself.
   */
  it("is filed against nobody when the address only matches a customer as a pattern", async () => {
    const owner = await db.customer.create({ data: { storeId: storeId(), email: "login-john@example.com" }, select: { id: true } });
    const store = { id: storeId(), name: ctx.store.name, url: "https://example.com" };

    await sendCustomerLoginCode({ store, email: "login-j_hn@example.com", code: "123456", purpose: "sign-in", minutes: 10 });
    await sendCustomerLoginCode({ store, email: "LOGIN-JOHN@example.com", code: "654321", purpose: "sign-in", minutes: 10 });

    const rows = await db.notificationDelivery.findMany({ where: { storeId: storeId(), kind: "CUSTOMER_LOGIN_CODE" }, orderBy: { createdAt: "asc" }, select: { recipient: true, customerId: true } });
    expect(rows.map((r) => [r.recipient, r.customerId])).toEqual([
      ["login-j_hn@example.com", null],
      ["LOGIN-JOHN@example.com", owner.id],
    ]);
  });
});
