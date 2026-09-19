import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderShipping } from "@/server/modules/orders/place";
import { cancelOrder, createFulfillment, createRefund, markAsPaid, setOrdersArchived } from "@/server/modules/orders/operations";
import { createReturn } from "@/server/modules/orders/returns";
import { editOrder, findUnfinishedEdit, getOrderEditState, previewOrderEdit } from "@/server/modules/orders/edit";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { buildOrderView, loadOrderExtras } from "@/app/(platform)/store/[handle]/orders/[id]/_components/order-view";
import { createSubscription, deleteSubscription } from "@/server/modules/webhooks";
import { renderNotificationPreview, sendNotification } from "@/server/modules/notifications";
import { DEV_MAIL_DIR } from "@/server/email";
import { NOTIFICATIONS, SENDABLE_KINDS, kindFromSlug, notificationSlug } from "@/server/modules/notifications/catalog";
import { saveNotificationSchema } from "@/server/modules/notifications/validation";
import { EMITTED_TOPICS, topicWire } from "@/server/modules/webhooks/topics";
import { orderSumsByBucket, totalOrderSums } from "@/server/modules/analytics/queries";
import { orderSumsOf, type OrderRecord } from "@/lib/analytics/metrics";
import { presetRange } from "@/lib/analytics/dates";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";
import { sweepDevMail } from "../support/dev-mail";
import { NEVER_SENT } from "../support/webhook-secrets";

/**
 * Order editing against the real database (docs/PLAN.md Appendix Q). Orders are paid manually, so
 * nothing here talks to Stripe.
 *
 * The thing worth proving over and over: the two halves of an edit are independent. What was added
 * becomes a balance the customer owes; what was removed goes back through the refund engine; and
 * the order's own columns end up saying exactly that.
 */

/**
 * The window between the edit's transactions, on purpose. `before` runs after the additions have
 * committed and before the refund starts — a real shipment in there, refused by the real guard —
 * and `crashAfter` kills the edit once the refund has committed. Both are off unless a test arms
 * them, so every other test here runs the untouched service.
 */
const refundHook = vi.hoisted(() => ({ before: null as null | (() => Promise<void>), crashAfter: false }));
vi.mock("@/server/modules/orders/operations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/modules/orders/operations")>();
  return {
    ...actual,
    createRefund: async (...args: Parameters<typeof actual.createRefund>) => {
      const before = refundHook.before;
      refundHook.before = null;
      if (before) await before();
      const result = await actual.createRefund(...args);
      if (refundHook.crashAfter) {
        refundHook.crashAfter = false;
        throw new Error("the process died after the refund committed");
      }
      return result;
    },
  };
});

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore("Order edits");
  other = await createTestStore("Other edits");
});
afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
});

// ───────────── builders ─────────────

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "DENY",
  tracked: true,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const productInput = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Item",
  handle: "",
  descriptionHtml: "",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variantInput()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

async function makeVariant(title: string, opts: { available?: number; tracked?: boolean; price?: number; policy?: "DENY" | "CONTINUE"; storeId?: string; locationId?: string } = {}) {
  const storeId = opts.storeId ?? ctx.store.id;
  const locationId = opts.locationId ?? ctx.location.id;
  const tracked = opts.tracked ?? true;
  const { id } = await saveProduct(
    storeId,
    null,
    productInput({
      title,
      variants: [variantInput({ tracked, price: opts.price ?? 2500, inventoryPolicy: opts.policy ?? "DENY", inventory: tracked ? [{ locationId, available: opts.available ?? 10 }] : [] })],
    }),
  );
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

function orderLine(v: Variant, quantity: number): PlaceOrderLine {
  return {
    key: v.id,
    variantId: v.id,
    productId: v.productId,
    title: v.product.title,
    variantTitle: null,
    sku: v.sku,
    vendor: v.product.vendor,
    imageUrl: null,
    quantity,
    unitPrice: v.price,
    discountedTotal: v.price * quantity,
    taxable: true,
    requiresShipping: true,
    weightGrams: 200,
    inventoryItemId: v.inventoryItemId,
    tracked: v.inventoryItem.tracked,
    inventoryPolicy: v.inventoryPolicy,
  };
}

const address = { firstName: "Test", lastName: "Buyer", company: null, address1: "1 Main St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: "United States", countryCode: "US", zip: "62701", phone: null };

function place(lines: PlaceOrderLine[], over: Partial<PlaceOrderInput> = {}) {
  const input: PlaceOrderInput = {
    storeId: ctx.store.id,
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    lines,
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "paid", gatewayName: "Manual" },
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
  return db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
}

/** A paid order of `quantity` units of one new variant. */
async function sold(title: string, quantity: number, opts: Parameters<typeof makeVariant>[1] = {}) {
  const v = await makeVariant(title, opts);
  const placed = await place([orderLine(v, quantity)]);
  const line = await db.lineItem.findFirstOrThrow({ where: { orderId: placed.orderId } });
  return { v, orderId: placed.orderId, lineId: line.id, total: placed.totalPrice };
}

const level = (v: Variant) => db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: v.inventoryItemId, locationId: ctx.location.id } } });
const orderRow = (orderId: string) => db.order.findUniqueOrThrow({ where: { id: orderId } });
const lineRows = (orderId: string) => db.lineItem.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
const actions = async (orderId: string) => (await db.event.findMany({ where: { subjectType: "ORDER", subjectId: orderId }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
const ledgerFor = (orderId: string) => db.inventoryAdjustment.findMany({ where: { referenceDocumentUri: `order:${orderId}` }, orderBy: [{ createdAt: "asc" }, { name: "asc" }] });

/** Every order of this store as the analytics reference implementation wants it. */
async function orderRecords(): Promise<OrderRecord[]> {
  const orders = await db.order.findMany({
    where: { storeId: ctx.store.id },
    include: { lineItems: { include: { discountAllocations: { include: { discountApplication: true } } } }, shippingLines: true, taxLines: true },
  });
  return orders.map((o) => ({
    processedAt: o.processedAt,
    test: o.test,
    taxesIncluded: o.taxesIncluded,
    customerId: o.customerId,
    lines: o.lineItems.map((l) => ({
      originalTotal: l.originalTotal,
      productDiscount: l.totalDiscount,
      orderDiscount: l.discountAllocations.filter((a) => a.discountApplication.discountClass === "ORDER").reduce((s, a) => s + a.allocatedAmount, 0),
    })),
    shipping: o.shippingLines.map((s) => s.discountedPrice),
    taxes: o.taxLines.map((t) => t.price),
  }));
}

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

const edit = (orderId: string, input: Record<string, unknown>, storeId = ctx.store.id) => editOrder(storeId, orderId, { id: crypto.randomUUID(), ...input }, null);

/** Fulfil units of the order's open fulfillment order, by line item id. */
async function fulfil(orderId: string, lines: { lineItemId: string; quantity: number }[]) {
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } }, include: { lineItems: true } });
  return createFulfillment(
    ctx.store.id,
    orderId,
    { fulfillmentOrderId: fo.id, lines: lines.map((l) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((x) => x.lineItemId === l.lineItemId)!.id, quantity: l.quantity })), notifyCustomer: false },
    null,
  );
}

// ───────────── adding ─────────────

describe("adding an item to a paid order", () => {
  it("writes the line, commits its stock and leaves exactly its price owed", async () => {
    const { orderId, total } = await sold("Edit Tee", 2);
    const extra = await makeVariant("Edit Mug", { price: 1200, available: 5 });
    const before = await level(extra);
    const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });

    const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 2 }] });
    expect(result.added).toEqual({ subtotal: 2400, tax: 0, total: 2400 });
    expect(result.amountDue).toBe(2400);
    expect(result.amountRefunded).toBe(0);
    expect(result.refundId).toBeNull();

    const lines = await lineRows(orderId);
    expect(lines).toHaveLength(2);
    const added = lines.find((l) => l.orderEditId)!;
    expect(added).toMatchObject({ orderEditId: result.orderEditId, quantity: 2, currentQuantity: 2, originalUnitPrice: 1200, discountedTotal: 2400, totalDiscount: 0, fulfilledQuantity: 0 });

    const order = await orderRow(orderId);
    // additions raise the as-placed columns as well as the current ones: the order page prints them
    expect(order.totalPrice).toBe(total + 2400);
    expect(order.currentTotalPrice).toBe(total + 2400);
    expect(order.totalLineItemsPrice).toBe(total + 2400);
    expect(order.financialStatus).toBe("PARTIALLY_PAID");
    expect(order.totalOutstanding).toBe(2400);
    expect(order.totalWeightGrams).toBe(200 * 2 + 200 * 2);

    // it joined the order's own open fulfillment order rather than making a second shipment
    expect(await db.fulfillmentOrder.count({ where: { orderId } })).toBe(1);
    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { fulfillmentOrderId: fo.id, lineItemId: added.id } });
    expect(foLine).toMatchObject({ totalQuantity: 2, remainingQuantity: 2, inventoryItemId: extra.inventoryItemId });

    const after = await level(extra);
    expect(after.available).toBe(before.available - 2);
    expect(after.committed).toBe(before.committed + 2);
    const ledger = await ledgerFor(orderId);
    expect(ledger.filter((r) => r.inventoryItemId === extra.inventoryItemId).map((r) => [r.name, r.delta, r.reason])).toEqual([
      ["AVAILABLE", -2, "ORDER_PLACED"],
      ["COMMITTED", 2, "ORDER_PLACED"],
    ]);
    expect(await actions(orderId)).toContain("edited");
    const event = await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } });
    expect(event.message).toBe("Order edited: added 2 × Edit Mug ($24.00 owed)");
  });

  it("is collected to the cent by Mark as paid, and no more", async () => {
    const { orderId, total } = await sold("Collect Tee", 1);
    const extra = await makeVariant("Collect Mug", { price: 1500 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect((await orderRow(orderId)).totalOutstanding).toBe(1500);

    await markAsPaid(ctx.store.id, orderId, null);
    const order = await orderRow(orderId);
    expect(order.financialStatus).toBe("PAID");
    expect(order.totalOutstanding).toBe(0);
    expect(order.totalReceived).toBe(total + 1500);
  });

  it("taxes the added line at today's rates, on a tax line that carries the order", async () => {
    const rate = await db.taxRate.create({ data: { storeId: ctx.store.id, countryCode: "US", provinceCode: "IL", title: "IL state tax", ratePpm: 62_500, position: 0 } });
    try {
      const { orderId } = await sold("Taxed Tee", 1);
      const extra = await makeVariant("Taxed Mug", { price: 1000 });
      const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
      expect(result.added).toEqual({ subtotal: 1000, tax: 63, total: 1063 });

      const added = (await lineRows(orderId)).find((l) => l.orderEditId)!;
      const taxLines = await db.taxLine.findMany({ where: { lineItemId: added.id } });
      // orderId is required, and is also what the order page's payment card sums
      expect(taxLines.map((t) => [t.orderId, t.title, t.ratePpm, t.price])).toEqual([[orderId, "IL state tax", 62_500, 63]]);
      const order = await orderRow(orderId);
      expect(order.totalTax).toBe(63);
      expect(order.totalOutstanding).toBe(1063);
    } finally {
      await db.taxRate.delete({ where: { id: rate.id } });
    }
  });

  it("prices the added line in the order's market, not at the raw catalogue price", async () => {
    const v = await makeVariant("Market Tee", { price: 2000 });
    // the buyer paid +20% for everything on this order; an added item costs the same +20%
    const placed = await place([{ ...orderLine(v, 1), unitPrice: 2400, discountedTotal: 2400 }], { marketPriceAdjustmentBps: 2000 });
    const extra = await makeVariant("Market Mug", { price: 1000 });
    const result = await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect(result.added.subtotal).toBe(1200);
    const added = (await lineRows(placed.orderId)).find((l) => l.orderEditId)!;
    expect(added.originalUnitPrice).toBe(1200);
  });

  it("makes a pickup order's added line join a PICK_UP fulfillment order at the pickup location", async () => {
    const pickup = await db.location.create({ data: { storeId: ctx.store.id, name: "Counter", countryCode: "US" } });
    try {
      const v = await makeVariant("Pickup Tee", { locationId: pickup.id });
      const placed = await place([orderLine(v, 1)], {
        shipping: { title: "Pickup", code: "pickup", handle: null, deliveryMethodType: "PICK_UP", pickupLocationId: pickup.id, originalPrice: 0, discountedPrice: 0 },
      });
      const extra = await makeVariant("Pickup Mug", { price: 900, locationId: pickup.id });
      const result = await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
      const added = (await lineRows(placed.orderId)).find((l) => l.orderEditId)!;
      const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
      expect(foLine.fulfillmentOrder.deliveryMethodType).toBe("PICK_UP");
      expect(foLine.fulfillmentOrder.assignedLocationId).toBe(pickup.id);
      expect(await db.fulfillmentOrder.count({ where: { orderId: placed.orderId } })).toBe(1);
      expect(result.added.subtotal).toBe(900);
      const stock = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: extra.inventoryItemId, locationId: pickup.id } } });
      expect(stock.committed).toBe(1);
    } finally {
      await db.order.deleteMany({ where: { storeId: ctx.store.id, shippingLines: { some: { pickupLocationId: pickup.id } } } });
      await db.location.delete({ where: { id: pickup.id } });
    }
  });

  it("reopens a closed order on a fulfillment order of its own", async () => {
    const { orderId, lineId } = await sold("Closed Tee", 1);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 1 }]);
    const closed = await orderRow(orderId);
    expect(closed.closedAt).not.toBeNull();
    const oldFo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });
    expect(oldFo.status).toBe("CLOSED");

    // nothing open to join, so the added line is routed the way placeOrder routes a new order's
    const extra = await makeVariant("Closed Mug", { price: 900 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });

    const after = await orderRow(orderId);
    expect(after.closedAt).toBeNull();
    expect(after.fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    const added = (await lineRows(orderId)).find((l) => l.orderEditId)!;
    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
    expect(foLine.fulfillmentOrder.id).not.toBe(oldFo.id);
    expect(foLine.fulfillmentOrder).toMatchObject({ status: "OPEN", deliveryMethodType: "SHIPPING", assignedLocationId: ctx.location.id });
    expect((await level(extra)).committed).toBe(1);
  });

  it("raises what the customer has spent, before the money arrives", async () => {
    const v = await makeVariant("Spender Tee", { price: 3000 });
    const placed = await place([orderLine(v, 1)], { email: "spender@example.com" });
    const customer = await db.customer.findFirstOrThrow({ where: { storeId: ctx.store.id, email: "spender@example.com" } });
    const before = customer.amountSpent;
    const extra = await makeVariant("Spender Mug", { price: 1100 });
    await edit(placed.orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).amountSpent).toBe(before + 1100);
  });
});

// ───────────── adding a shipping charge ─────────────

/** A shipping line for `place()`; the pieces every case here varies are the two prices. */
const postage = (over: Partial<PlaceOrderShipping> = {}): PlaceOrderShipping => ({
  title: "Standard",
  code: "standard",
  handle: null,
  deliveryMethodType: "SHIPPING",
  pickupLocationId: null,
  originalPrice: 500,
  discountedPrice: 500,
  ...over,
});

const shippingRows = (orderId: string) => db.shippingLine.findMany({ where: { orderId }, orderBy: { id: "asc" } });
const addShipping = (title: string, price: number) => ({ additions: [], removals: [], shippingAdditions: [{ title, price }] });

/** The address every order here is placed with (`orderInput`), and so the one its emails go to. */
const BUYER = "buyer@example.com";

/**
 * The newest email this run wrote for `to`, as the file transport left it in `.data/mail`. Vitest
 * runs with no RESEND_API_KEY and NODE_ENV="test", so `sendEmail` takes the file branch — which is
 * the only way to read the rendered HTML back: `NotificationDelivery` keeps the recipient and the
 * subject, never the body.
 */
function latestMailHtml(since: number, to: string): string {
  const files = readdirSync(DEV_MAIL_DIR)
    .filter((f) => f.endsWith(".json") && Number(f.split("-")[0]) >= since)
    .sort()
    .reverse();
  for (const file of files) {
    const mail = JSON.parse(readFileSync(path.join(DEV_MAIL_DIR, file), "utf8")) as { to: string[]; html: string };
    if (mail.to.includes(to)) return mail.html;
  }
  throw new Error(`no email to ${to} written since ${since}`);
}

/** The store's own tax setup for one case, undone afterwards so the rest of the file is untouched. */
async function withTaxedShipping<T>(ratePpm: number, run: () => Promise<T>): Promise<T> {
  const rate = await db.taxRate.create({ data: { storeId: ctx.store.id, countryCode: "US", provinceCode: "IL", title: "IL state tax", ratePpm, position: 0 } });
  await db.store.update({ where: { id: ctx.store.id }, data: { taxShipping: true } });
  try {
    return await run();
  } finally {
    await db.store.update({ where: { id: ctx.store.id }, data: { taxShipping: false } });
    await db.taxRate.delete({ where: { id: rate.id } });
  }
}

describe("adding a shipping charge to a placed order", () => {
  it("writes the line and its tax, and moves exactly the order's shipping and total columns", async () => {
    await withTaxedShipping(62_500, async () => {
      const v = await makeVariant("Postage Tee", { price: 2500 });
      const placed = await place([orderLine(v, 1)], { shipping: postage(), expectedTotal: 3000 });
      const before = await orderRow(placed.orderId);
      expect([before.totalShippingPrice, before.currentShippingPrice, before.totalPrice, before.currentTotalPrice]).toEqual([500, 500, 3000, 3000]);

      // the preview the merchant approves, through the request schema the preview action parses
      const request = addShipping("Express post", 800);
      const plan = await previewOrderEdit(ctx.store.id, placed.orderId, request);
      expect(plan.errors).toEqual([]);
      expect(plan.shippingBlocked).toBeNull();
      expect(plan.addedShipping).toEqual({ price: 800, tax: 50, total: 850 });
      expect(plan.amountDue).toBe(850);

      const result = await edit(placed.orderId, request);
      // the number on the screen is the number that was written
      expect(result.amountDue).toBe(plan.amountDue);
      expect(result.added).toEqual({ subtotal: 800, tax: 50, total: 850 });
      expect(result.refundId).toBeNull();

      const lines = await shippingRows(placed.orderId);
      expect(lines).toHaveLength(2);
      const added = lines[1];
      expect(added).toMatchObject({
        title: "Express post",
        custom: true,
        source: "platform",
        deliveryMethodType: "SHIPPING",
        pickupLocationId: null,
        // nothing discounts it, so all three prices are the one the merchant typed
        originalPrice: 800,
        discountedPrice: 800,
        currentDiscountedPrice: 800,
      });
      // its tax belongs to the shipping line and to the order: orderId is what the payment card sums
      const taxLines = await db.taxLine.findMany({ where: { shippingLineId: added.id } });
      expect(taxLines.map((t) => [t.orderId, t.lineItemId, t.title, t.ratePpm, t.price])).toEqual([[placed.orderId, null, "IL state tax", 62_500, 50]]);

      const order = await orderRow(placed.orderId);
      expect(order.currentShippingPrice).toBe(before.currentShippingPrice + 800);
      expect(order.currentTotalPrice).toBe(before.currentTotalPrice + 850);
      expect(order.currentTotalTax).toBe(before.currentTotalTax + 50);
      // and the as-placed twins with them: Appendix Q's rule for an addition, which is what keeps
      // totalPrice = subtotalPrice + totalShippingPrice + totalTax true on an edited order
      expect(order.totalShippingPrice).toBe(before.totalShippingPrice + 800);
      expect(order.totalPrice).toBe(before.totalPrice + 850);
      expect(order.totalTax).toBe(before.totalTax + 50);
      expect(order.totalPrice).toBe(order.subtotalPrice + order.totalShippingPrice + order.totalTax);
      // no item column moved: a postage charge is not a line item
      expect([order.totalLineItemsPrice, order.subtotalPrice, order.currentSubtotalPrice]).toEqual([before.totalLineItemsPrice, before.subtotalPrice, before.currentSubtotalPrice]);

      expect(order.financialStatus).toBe("PARTIALLY_PAID");
      expect(order.totalOutstanding).toBe(850);
      const event = await db.event.findFirstOrThrow({ where: { subjectId: placed.orderId, action: "edited" } });
      expect(event.message).toBe('Order edited: added shipping "Express post" ($8.50 owed)');

      // …and Mark as paid collects it to the cent and no more
      await markAsPaid(ctx.store.id, placed.orderId, null);
      const paid = await orderRow(placed.orderId);
      expect(paid.financialStatus).toBe("PAID");
      expect(paid.totalOutstanding).toBe(0);
      expect(paid.totalReceived).toBe(before.totalReceived + 850);
    });
  });

  it("keeps the admin's payment card adding up, and the dashboard's shipping total with it", async () => {
    await withTaxedShipping(62_500, async () => {
      const v = await makeVariant("Card Tee", { price: 2000 });
      const placed = await place([orderLine(v, 1)], { shipping: postage({ originalPrice: 0, discountedPrice: 0 }), expectedTotal: 2000 });
      await edit(placed.orderId, addShipping("Courier", 1200));

      // the order page's payment card: its rows still sum to the total it prints
      const detail = await getOrderDetail(ctx.store.id, placed.orderId);
      const extras = await loadOrderExtras(ctx.store.id, detail!.order);
      const view = buildOrderView(detail!, { handle: "demo", timeZone: "UTC", imageFor: extras.imageFor, customerOrdinal: extras.customerOrdinal, draftOrder: extras.draftOrder, disputes: extras.disputes, unfinishedEdit: extras.unfinishedEdit, locations: extras.locations });
      const rows = (xs: { amount: number }[]) => xs.reduce((s, r) => s + r.amount, 0);
      expect(view.payment.shipping.map((r) => [r.detail, r.amount])).toEqual([
        ["Standard", 0],
        ["Courier", 1200],
      ]);
      expect(view.payment.subtotal + rows(view.payment.discounts) + rows(view.payment.shipping) + rows(view.payment.taxes)).toBe(view.payment.total);

      // analytics read the ShippingLine and TaxLine rows, never the order's columns: the SQL sums
      // and the reference implementation still agree about this store once an edit has added postage
      const range = presetRange("last_30_days", "UTC", new Date());
      const [buckets, records] = await Promise.all([orderSumsByBucket(ctx.store.id, range), orderRecords()]);
      const reference = orderSumsOf(records, range.start, range.end);
      expect(totalOrderSums(buckets)).toEqual(reference);
      expect(reference.shipping).toBeGreaterThanOrEqual(1200);
    });
  });

  it("is owed on top of an item addition, and independently of what the same save refunds", async () => {
    const { orderId, lineId, total } = await sold("Mixed Tee", 2);
    const extra = await makeVariant("Mixed Mug", { price: 900 });
    const before = await orderRow(orderId);
    const request = { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }], shippingAdditions: [{ title: "Next day", price: 700 }] };
    const plan = await previewOrderEdit(ctx.store.id, orderId, request);
    expect(plan.amountDue).toBe(1600);
    expect(plan.amountToRefund).toBe(2500);

    const result = await edit(orderId, request);
    expect(result.amountDue).toBe(1600);
    expect(result.amountRefunded).toBe(2500);
    const order = await orderRow(orderId);
    // the two halves are never netted: the postage and the added mug are owed, the unit went back
    expect(order.totalPrice).toBe(total + 1600);
    expect(order.currentTotalPrice).toBe(total + 1600 - 2500);
    expect(order.totalShippingPrice).toBe(before.totalShippingPrice + 700);
    expect(order.currentShippingPrice).toBe(before.currentShippingPrice + 700);
    expect(order.totalOutstanding).toBe(plan.newTotalOutstanding);
    const event = await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } });
    expect(event.message).toBe('Order edited: added 1 × Mixed Mug, shipping "Next day" ($16.00 owed); removed 1 × Mixed Tee ($25.00 refunded)');
  });

  it("stays on the order when the refund half is refused, and no second charge can join that edit", async () => {
    const { orderId, lineId } = await sold("Halfway Tee", 2);
    const before = await orderRow(orderId);
    const id = crypto.randomUUID();
    const draft = { additions: [], removals: [{ lineItemId: lineId, quantity: 1 }], shippingAdditions: [{ title: "Courier", price: 600 }] };

    refundHook.before = async () => {
      throw new UserError("The refund was declined.");
    };
    // and the sentence names what was written. No items were added here — a shipping charge was —
    // so "the items you added are already on this order" would send the merchant looking for rows
    // that do not exist.
    const refused = await userError(editOrder(ctx.store.id, orderId, { id, ...draft }, null));
    expect(refused).toContain("The shipping charge you added is already on this order");
    expect(refused).not.toContain("items you added");
    // the charge committed with the first transaction, and the edit is unapplied
    expect(await shippingRows(orderId)).toHaveLength(1);
    expect((await orderRow(orderId)).currentTotalPrice).toBe(before.currentTotalPrice + 600);
    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).toBeNull();

    // the same draft, previewed with that id: the charge is written and this half can take no more
    const resumed = await previewOrderEdit(ctx.store.id, orderId, draft, id);
    expect(resumed.resuming).toMatchObject({ added: { total: 600 }, refunded: false });
    expect(resumed.errors.map((e) => e.code)).toContain("RESUME_ADDITIONS_LOCKED");
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...draft }, null))).toContain("Part of this edit is already saved");
    expect(await shippingRows(orderId)).toHaveLength(1);

    // …and taking the charge back out is a way forward the engine accepts, which is the whole
    // reason the screen must keep that control reachable on a resume: a plan with an error the
    // merchant cannot clear is a dead end, not a refusal.
    const escaped = await previewOrderEdit(ctx.store.id, orderId, { ...draft, shippingAdditions: [] }, id);
    expect(escaped.errors, "a resumed plan with the charge removed is clean").toEqual([]);
    expect(escaped.resuming).toMatchObject({ added: { total: 600 } });

    // finishing it without the charge writes nothing more and still describes the postage
    const finished = await editOrder(ctx.store.id, orderId, { id, additions: [], removals: [], shippingAdditions: [] }, null);
    expect(finished.orderEditId).toBe(id);
    expect(finished.added.total).toBe(600);
    expect(await shippingRows(orderId)).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe("Order edited: added shipping ($6.00 owed)");
  });

  it("refuses an order that already carries more than one shipping charge", async () => {
    const v = await makeVariant("Twice Tee", { price: 2000 });
    const placed = await place([orderLine(v, 1)], { shipping: postage(), expectedTotal: 2500 });
    await edit(placed.orderId, addShipping("Second", 300));
    expect(await shippingRows(placed.orderId)).toHaveLength(2);

    const plan = await previewOrderEdit(ctx.store.id, placed.orderId, addShipping("Third", 300));
    expect(plan.shippingBlocked).toMatch(/already carries more than one shipping charge/);
    expect(plan.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(await userError(edit(placed.orderId, addShipping("Third", 300)))).toMatch(/already carries more than one shipping charge/);
    expect(await shippingRows(placed.orderId)).toHaveLength(2);
  });

  it("refuses an order that carries a free-shipping discount", async () => {
    const v = await makeVariant("Freeship Tee", { price: 2000 });
    const placed = await place([orderLine(v, 1)], {
      shipping: postage({ discountedPrice: 0 }),
      applications: [
        {
          index: 0,
          type: "AUTOMATIC",
          discountId: null,
          title: "Free shipping",
          code: null,
          discountClass: "SHIPPING",
          allocationMethod: "ACROSS",
          targetSelection: "ALL",
          targetType: "SHIPPING_LINE",
          valueType: "PERCENTAGE",
          percentageBps: 10_000,
          amount: null,
        },
      ],
      allocations: [{ applicationIndex: 0, lineKey: null, amount: 500 }],
      expectedTotal: 2000,
    });
    const plan = await previewOrderEdit(ctx.store.id, placed.orderId, addShipping("Express post", 800));
    expect(plan.shippingBlocked).toMatch(/shipping discount/);
    expect(plan.errors.map((e) => e.code)).toEqual(["SHIPPING_NOT_EDITABLE"]);
    expect(await userError(edit(placed.orderId, addShipping("Express post", 800)))).toMatch(/shipping discount/);
    expect(await shippingRows(placed.orderId)).toHaveLength(1);
  });

  it("refuses an order the customer collects in person", async () => {
    const pickup = await db.location.create({ data: { storeId: ctx.store.id, name: "Counter B", countryCode: "US" } });
    try {
      const v = await makeVariant("Collected Tee", { locationId: pickup.id });
      const placed = await place([orderLine(v, 1)], {
        shipping: postage({ title: "Pickup", code: "pickup", deliveryMethodType: "PICK_UP", pickupLocationId: pickup.id, originalPrice: 0, discountedPrice: 0 }),
        expectedTotal: 2500,
      });
      const plan = await previewOrderEdit(ctx.store.id, placed.orderId, addShipping("Express post", 800));
      expect(plan.shippingBlocked).toMatch(/collected in person/);
      expect(await userError(edit(placed.orderId, addShipping("Express post", 800)))).toMatch(/collected in person/);
      expect(await shippingRows(placed.orderId)).toHaveLength(1);
    } finally {
      await db.order.deleteMany({ where: { storeId: ctx.store.id, shippingLines: { some: { pickupLocationId: pickup.id } } } });
      await db.location.delete({ where: { id: pickup.id } });
    }
  });
});

// ───────────── removing ─────────────

describe("removing an unshipped unit", () => {
  it("refunds it through the refund engine and puts it back into stock", async () => {
    const { v, orderId, lineId, total } = await sold("Remove Tee", 2);
    const before = await level(v);

    const result = await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(result.amountDue).toBe(0);
    expect(result.amountRefunded).toBe(2500);
    expect(result.removed.total).toBe(2500);

    const refund = await db.refund.findUniqueOrThrow({ where: { id: result.refundId! }, include: { lineItems: true, orderEdit: true } });
    // the edit id is the refund id: one key for the whole submission
    expect(refund.id).toBe(result.orderEditId);
    expect(refund.orderEdit?.id).toBe(result.orderEditId);
    expect(refund.totalRefunded).toBe(2500);
    expect(refund.lineItems.map((l) => [l.quantity, l.restockType])).toEqual([[1, "CANCEL"]]);
    // no discrepancy adjustment: the refund was for exactly what came off
    expect(await db.orderAdjustment.count({ where: { refundId: refund.id } })).toBe(0);

    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ quantity: 2, currentQuantity: 1, refundedQuantity: 1, fulfilledQuantity: 0 });
    const order = await orderRow(orderId);
    // removals lower only the current columns; the as-placed total still says what was ordered
    expect(order.totalPrice).toBe(total);
    expect(order.currentTotalPrice).toBe(total - 2500);
    expect(order.financialStatus).toBe("PARTIALLY_REFUNDED");

    const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: lineId } });
    expect(foLine).toMatchObject({ totalQuantity: 1, remainingQuantity: 1 });
    const after = await level(v);
    expect(after.available).toBe(before.available + 1);
    expect(after.committed).toBe(before.committed - 1);
    const restock = await db.inventoryAdjustment.findMany({ where: { referenceDocumentUri: `refund:${refund.id}` }, orderBy: { name: "asc" } });
    expect(restock.map((r) => [r.name, r.delta, r.reason])).toEqual([
      ["AVAILABLE", 1, "REFUND_RESTOCK"],
      ["COMMITTED", -1, "REFUND_RESTOCK"],
    ]);
  });

  it("refuses units that have shipped, and never touches fulfilledQuantity", async () => {
    const { orderId, lineId } = await sold("Shipped Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Only 1 of Shipped Tee can be removed");

    const extra = await makeVariant("Shipped Mug", { price: 800 });
    await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ fulfilledQuantity: 2, currentQuantity: 2, refundedQuantity: 1 });
    expect((await orderRow(orderId)).fulfillmentStatus).toBe("PARTIALLY_FULFILLED");
  });
});

// ───────────── both halves at once ─────────────

describe("one save that adds and removes", () => {
  it("owes for what was added and refunds what was removed, without netting them", async () => {
    const { v, orderId, lineId, total } = await sold("Both Tee", 2);
    const extra = await makeVariant("Both Mug", { price: 1800 });
    const beforeTee = await level(v);
    const beforeMug = await level(extra);

    const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(result.amountDue).toBe(1800);
    expect(result.amountRefunded).toBe(2500);

    const order = await orderRow(orderId);
    expect(order.totalPrice).toBe(total + 1800);
    expect(order.currentTotalPrice).toBe(total + 1800 - 2500);
    // the customer owes exactly the added item; the removed one went back on the original payment
    expect(order.totalOutstanding).toBe(1800);
    expect(order.totalRefunded).toBe(2500);

    expect((await level(v)).available).toBe(beforeTee.available + 1);
    expect((await level(extra)).available).toBe(beforeMug.available - 1);
    const event = await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } });
    expect(event.message).toBe("Order edited: added 1 × Both Mug ($18.00 owed); removed 1 × Both Tee ($25.00 refunded)");
  });
});

// ───────────── idempotency ─────────────

describe("the edit id is the idempotency key", () => {
  it("changes nothing when the same submission arrives twice", async () => {
    const { orderId, lineId } = await sold("Replay Tee", 2);
    const extra = await makeVariant("Replay Mug", { price: 1000 });
    const input = { id: crypto.randomUUID(), additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    const first = await editOrder(ctx.store.id, orderId, input, null);
    const snapshot = await orderRow(orderId);
    const second = await editOrder(ctx.store.id, orderId, input, null);

    expect(second).toEqual(first);
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(1);
    expect(await db.refund.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(1);
    const after = await orderRow(orderId);
    expect({ total: after.totalPrice, current: after.currentTotalPrice, outstanding: after.totalOutstanding, refunded: after.totalRefunded }).toEqual({
      total: snapshot.totalPrice,
      current: snapshot.currentTotalPrice,
      outstanding: snapshot.totalOutstanding,
      refunded: snapshot.totalRefunded,
    });
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
  });
});

// ───────────── the balance the screen promises ─────────────

describe("what the customer owes afterwards", () => {
  it("is what the screen said it would be on an order nothing was paid for", async () => {
    const v = await makeVariant("Owed Tee", { price: 2500 });
    // cash on delivery: the balance is the whole order and no money can come back
    const placed = await place([orderLine(v, 2)], { payment: { kind: "manual", providerId: null, gatewayName: "Cash on delivery" } });
    const lineId = (await lineRows(placed.orderId))[0].id;
    const extra = await makeVariant("Owed Mug", { price: 1200 });
    expect((await orderRow(placed.orderId)).totalOutstanding).toBe(5000);

    const request = { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };
    const plan = await previewOrderEdit(ctx.store.id, placed.orderId, request);
    // nothing was received, so the removed unit takes itself off the balance instead of being refunded
    expect(plan.amountToRefund).toBe(0);
    expect(plan.removed.total).toBe(2500);
    expect(plan.newTotalOutstanding).toBe(5000 + 1200 - 2500);

    const result = await edit(placed.orderId, request);
    expect(result.amountRefunded).toBe(0);
    const order = await orderRow(placed.orderId);
    // the number on the screen is the number that was written
    expect(order.totalOutstanding).toBe(plan.newTotalOutstanding);
    expect(order.currentTotalPrice).toBe(3700);
    expect(order.totalRefunded).toBe(0);
    expect(order.financialStatus).toBe("PENDING");
  });

  it("is what the screen said it would be on a paid one", async () => {
    const { orderId, lineId } = await sold("Owed Paid Tee", 2);
    const extra = await makeVariant("Owed Paid Mug", { price: 1200 });
    const request = { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };
    const plan = await previewOrderEdit(ctx.store.id, orderId, request);
    expect(plan.amountToRefund).toBe(2500);
    expect(plan.newTotalOutstanding).toBe(1200);
    await edit(orderId, request);
    expect((await orderRow(orderId)).totalOutstanding).toBe(plan.newTotalOutstanding);
  });
});

// ───────────── an attempt that died halfway ─────────────

describe("an edit that is interrupted between its transactions", () => {
  it("leaves the added items on the order, and the same id finishes it instead of adding them twice", async () => {
    const { orderId, lineId } = await sold("Window Tee", 2);
    const extra = await makeVariant("Window Mug", { price: 1100, available: 5 });
    const beforeMug = await level(extra);
    const id = crypto.randomUUID();

    // the additions commit, then a shipment goes out before the refund can run
    refundHook.before = async () => void (await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]));
    const message = await userError(editOrder(ctx.store.id, orderId, { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] }, null));
    expect(message).toContain("Window Tee has been fulfilled since this was prepared.");
    // and it says so, because telling the merchant to start again would add the mug a second time
    expect(message).toContain("already on this order");

    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).toBeNull();
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
    expect(await actions(orderId)).not.toContain("edited");

    // the retry is the same submission: it resumes the edit rather than starting a second one
    const finished = await editOrder(ctx.store.id, orderId, { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [] }, null);
    expect(finished.orderEditId).toBe(id);
    expect(finished.added.total).toBe(1100);
    expect(finished.removed.total).toBe(0);
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);
    // the stock the first attempt committed was never committed again
    expect((await level(extra)).available).toBe(beforeMug.available - 1);
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe("Order edited: added 1 × Window Mug ($11.00 owed)");
  });

  it("prices only the half a save would still write, and refuses an item picked after the refusal", async () => {
    const { orderId, lineId } = await sold("Drift Tee", 2);
    const mug = await makeVariant("Drift Mug", { price: 1500 });
    const cap = await makeVariant("Drift Cap", { price: 800, available: 5 });
    const capBefore = await level(cap);
    const id = crypto.randomUUID();
    const draft = { additions: [{ variantId: mug.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    const first = await previewOrderEdit(ctx.store.id, orderId, draft);
    expect([first.added.total, first.amountToRefund, first.newOrderTotal]).toEqual([1500, 2500, 6500]);

    // the additions commit, the refund is refused, and the screen keeps this submission's id
    refundHook.before = async () => {
      throw new UserError("The refund was declined.");
    };
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...draft }, null))).toContain("already on this order");
    expect((await lineRows(orderId)).filter((l) => l.orderEditId === id)).toHaveLength(1);

    // The same draft, previewed with that id. The mug is on the order now and inside its totals, so
    // pricing the draft in full would promise $15.00 more than a save can write.
    const resumed = await previewOrderEdit(ctx.store.id, orderId, draft, id);
    expect(resumed.resuming).toMatchObject({ added: { subtotal: 1500, total: 1500 }, refunded: false });
    expect(resumed.resuming!.additions.map((a) => [a.name, a.quantity, a.total])).toEqual([["Drift Mug", 1, 1500]]);
    expect([resumed.added.total, resumed.amountDue]).toEqual([0, 0]);
    expect([resumed.newOrderTotal, resumed.amountToRefund]).toEqual([6500, 2500]);
    expect(resumed.errors).toEqual([]);

    // an item picked after the refusal belongs to no half of this edit, and is named rather than dropped
    const withCap = { additions: [...draft.additions, { variantId: cap.id, quantity: 1 }], removals: draft.removals };
    const locked = await previewOrderEdit(ctx.store.id, orderId, withCap, id);
    expect(locked.errors.map((e) => e.code)).toEqual(["RESUME_ADDITIONS_LOCKED"]);
    expect(locked.errors[0].message).toContain("Drift Cap");
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...withCap }, null))).toContain("Drift Cap");
    expect((await level(cap)).available).toBe(capBefore.available);

    // and what the save writes is what the resumed preview said
    const saved = await editOrder(ctx.store.id, orderId, { id, ...draft }, null);
    expect([saved.added.total, saved.removed.total, saved.amountRefunded]).toEqual([1500, 2500, 2500]);
    const order = await orderRow(orderId);
    expect([order.totalPrice, order.currentTotalPrice]).toEqual([resumed.newOrderTotal, resumed.newCurrentTotal]);
    expect(order.totalOutstanding).toBe(resumed.newTotalOutstanding);
    expect((await lineRows(orderId)).filter((l) => l.variantId === cap.id)).toHaveLength(0);
  });

  it("finishes an edit whose refund committed before the last transaction ran", async () => {
    const { orderId, lineId } = await sold("Resume Tee", 2);
    const extra = await makeVariant("Resume Mug", { price: 900 });
    const id = crypto.randomUUID();
    const request = { id, additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };

    refundHook.crashAfter = true;
    await expect(editOrder(ctx.store.id, orderId, request, null)).rejects.toThrow("the process died after the refund committed");
    // the money is back and the items are off, but nothing says the edit happened
    expect((await db.refund.findUniqueOrThrow({ where: { id } })).totalRefunded).toBe(2500);
    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).toBeNull();
    expect(await actions(orderId)).not.toContain("edited");

    // saving again re-plans nothing: the removals it would re-plan have already been applied
    const finished = await editOrder(ctx.store.id, orderId, request, null);
    expect(finished).toMatchObject({ orderEditId: id, refundId: id, amountDue: 900, amountRefunded: 2500 });
    expect(finished.removed.total).toBe(2500);
    const applied = await db.orderEdit.findUniqueOrThrow({ where: { id } });
    expect(applied.appliedAt).not.toBeNull();
    expect([applied.refundId, applied.addedTotal, applied.removedTotal]).toEqual([id, 900, 2500]);
    expect(await db.refund.count({ where: { orderId } })).toBe(1);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(1);
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 1, refundedQuantity: 1 });
    // the timeline describes the whole edit, although this attempt planned neither half of it
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe(
      "Order edited: added 1 × Resume Mug ($9.00 owed); removed 1 × Resume Tee ($25.00 refunded)",
    );
  });
});

// ───────────── finding a half-saved edit again ─────────────

/**
 * The invariant this section holds: an interrupted edit can always be found again from the order
 * page and then finished or written off, and finishing it never puts a second copy of its items on
 * the order. The id that makes that possible lived in the edit screen's memory alone, so everything
 * here is about the order page handing it back.
 */
describe("an interrupted edit, found again from the order page", () => {
  /** The admin order page's view model, built exactly as the page builds it. */
  async function orderView(orderId: string) {
    const detail = await getOrderDetail(ctx.store.id, orderId);
    if (!detail) throw new Error(`no order ${orderId}`);
    const extras = await loadOrderExtras(ctx.store.id, detail.order);
    return buildOrderView(detail, {
      handle: "demo",
      timeZone: "UTC",
      imageFor: extras.imageFor,
      customerOrdinal: extras.customerOrdinal,
      draftOrder: extras.draftOrder,
      disputes: extras.disputes,
      unfinishedEdit: extras.unfinishedEdit,
      locations: extras.locations,
    });
  }

  /**
   * An edit whose additions committed and whose refund was then refused — the state the merchant is
   * left in when the tab holding the submission id is gone. Returns that id.
   */
  async function interrupt(orderId: string, additions: { variantId: string; quantity: number }[], removals: { lineItemId: string; quantity: number }[]) {
    const id = crypto.randomUUID();
    refundHook.before = async () => {
      throw new UserError("The refund was declined.");
    };
    expect(await userError(editOrder(ctx.store.id, orderId, { id, additions, removals }, null))).toContain("already on this order");
    return id;
  }

  const moneyOf = async (orderId: string) => {
    const o = await orderRow(orderId);
    return {
      totalPrice: o.totalPrice,
      currentTotalPrice: o.currentTotalPrice,
      totalReceived: o.totalReceived,
      totalRefunded: o.totalRefunded,
      totalOutstanding: o.totalOutstanding,
      financialStatus: o.financialStatus,
    };
  };

  it("is listed for the order with the id that can finish it, and drops off once it is applied", async () => {
    const { orderId, lineId } = await sold("Found Tee", 2);
    const mug = await makeVariant("Found Mug", { price: 1100 });
    expect(await findUnfinishedEdit(ctx.store.id, orderId)).toBeNull();

    const id = await interrupt(orderId, [{ variantId: mug.id, quantity: 1 }], [{ lineItemId: lineId, quantity: 1 }]);

    // the row `editOrder` wrote first and never stamped: this is what "an edit that died between
    // the transactions" looks like from outside, and it is the only trace of the id
    expect(await findUnfinishedEdit(ctx.store.id, orderId)).toMatchObject({ id, additions: [{ name: "Found Mug", quantity: 1 }], addedTotal: 1100, refunded: false });
    // …and the page says so, with the link that hands the id back to the edit screen
    expect((await orderView(orderId)).unfinishedEdit).toMatchObject({
      id,
      additions: [{ name: "Found Mug", quantity: 1 }],
      addedTotal: 1100,
      refunded: false,
      resumeHref: `/store/demo/orders/${orderId}/edit?edit=${id}`,
    });
    // another store's order page never sees it
    expect(await findUnfinishedEdit(other.store.id, orderId)).toBeNull();

    // an order the edit screen refuses to open is not offered the way back into it
    await setOrdersArchived(ctx.store.id, [orderId], true, null);
    expect((await orderView(orderId)).unfinishedEdit).toBeNull();
    await setOrdersArchived(ctx.store.id, [orderId], false, null);
    expect((await orderView(orderId)).unfinishedEdit).not.toBeNull();

    // finishing it is what clears the banner — nothing else does
    await editOrder(ctx.store.id, orderId, { id, additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] }, null);
    expect(await findUnfinishedEdit(ctx.store.id, orderId)).toBeNull();
    expect((await orderView(orderId)).unfinishedEdit).toBeNull();
  });

  it("finishes only the half that is missing, so the items it added are never written twice", async () => {
    const { orderId, lineId, total } = await sold("Twice Tee", 2);
    const mug = await makeVariant("Twice Mug", { price: 1300, available: 6 });
    const beforeMug = await level(mug);

    const id = await interrupt(orderId, [{ variantId: mug.id, quantity: 1 }], [{ lineItemId: lineId, quantity: 1 }]);
    const found = await findUnfinishedEdit(ctx.store.id, orderId);

    // the id comes back from the page, and the screen's first preview uses it: the plan prices the
    // removal half only, because the mug is already on the order and inside its totals
    const resumed = await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] }, found!.id);
    expect(resumed.resuming).toMatchObject({ added: { subtotal: 1300, total: 1300 }, refunded: false });
    expect(resumed.added.total).toBe(0);
    expect(resumed.amountToRefund).toBe(2500);

    const finished = await editOrder(ctx.store.id, orderId, { id: found!.id, additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] }, null);
    expect(finished.orderEditId).toBe(id);
    // the duplication this whole feature prevents: one edit, one copy of the mug, one refund
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(1);
    const added = (await lineRows(orderId)).filter((l) => l.orderEditId === id);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ quantity: 1, currentQuantity: 1, originalUnitPrice: 1300 });
    expect(await db.refund.count({ where: { orderId } })).toBe(1);
    // …and one timeline entry, describing both halves although this attempt planned only one
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe(
      "Order edited: added 1 × Twice Mug ($13.00 owed); removed 1 × Twice Tee ($25.00 refunded)",
    );
    // the mug's stock was committed once, by the attempt that died
    expect((await level(mug)).available).toBe(beforeMug.available - 1);
    const order = await orderRow(orderId);
    expect(order.totalPrice).toBe(total + 1300);
    expect(order.totalOutstanding).toBe(1300);
  });

  it("refuses a resume the order has moved on from, naming what can no longer join it", async () => {
    const { orderId, lineId } = await sold("Stale Tee", 2);
    const mug = await makeVariant("Stale Mug", { price: 900 });
    const cap = await makeVariant("Stale Cap", { price: 400, available: 4 });
    const capBefore = await level(cap);

    const id = await interrupt(orderId, [{ variantId: mug.id, quantity: 1 }], [{ lineItemId: lineId, quantity: 1 }]);

    // resumed from the banner, the screen may add nothing: the added half is written and closed
    const withCap = { additions: [{ variantId: cap.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] };
    const plan = await previewOrderEdit(ctx.store.id, orderId, withCap, id);
    expect(plan.errors.map((e) => e.code)).toEqual(["RESUME_ADDITIONS_LOCKED"]);
    expect(plan.errors[0].message).toContain("Stale Cap");
    expect(await userError(editOrder(ctx.store.id, orderId, { id, ...withCap }, null))).toContain("Stale Cap");
    // nothing moved, and the way back into the edit is still on the page
    expect((await level(cap)).available).toBe(capBefore.available);
    expect((await lineRows(orderId)).filter((l) => l.variantId === cap.id)).toHaveLength(0);
    expect((await orderView(orderId)).unfinishedEdit).toMatchObject({ id });

    // an id the order has finished with is not a resume at all: the screen must not adopt it, or a
    // save would replay an applied edit and report a write that never happened
    await editOrder(ctx.store.id, orderId, { id, additions: [], removals: [] }, null);
    expect(await findUnfinishedEdit(ctx.store.id, orderId)).toBeNull();
    expect((await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [] }, id)).resuming).toBeUndefined();
  });

  it("writes off an edit the merchant decides not to finish, moving neither money nor stock", async () => {
    const { orderId, lineId } = await sold("Written Tee", 2);
    const mug = await makeVariant("Written Mug", { price: 1000 });

    const id = await interrupt(orderId, [{ variantId: mug.id, quantity: 1 }], [{ lineItemId: lineId, quantity: 1 }]);
    const moneyBefore = await moneyOf(orderId);
    const mugBefore = await level(mug);
    const teeLine = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });

    // "finish it as it stands": no removals, so no refund is planned and none is written
    const done = await editOrder(ctx.store.id, orderId, { id, additions: [], removals: [] }, null);
    expect(done).toMatchObject({ orderEditId: id, refundId: null, amountRefunded: 0, removed: { subtotal: 0, tax: 0, total: 0 } });
    expect((await db.orderEdit.findUniqueOrThrow({ where: { id } })).appliedAt).not.toBeNull();

    // every figure and every unit exactly where the interrupted attempt left them
    expect(await moneyOf(orderId)).toEqual(moneyBefore);
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
    const mugAfter = await level(mug);
    expect([mugAfter.available, mugAfter.committed]).toEqual([mugBefore.available, mugBefore.committed]);
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({
      currentQuantity: teeLine.currentQuantity,
      refundedQuantity: teeLine.refundedQuantity,
    });
    // and the edit is recorded for what it actually did, so the page stops asking about it
    expect((await actions(orderId)).filter((a) => a === "edited")).toHaveLength(1);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe("Order edited: added 1 × Written Mug ($10.00 owed)");
    expect((await orderView(orderId)).unfinishedEdit).toBeNull();
  });

  /**
   * The same "finish it as it stands" on the other shape of interrupted edit: one that only ever
   * meant to take units off, whose refund was refused before anything was written. Both halves are
   * then empty, and the timeline entry has to be a sentence — it used to end at the colon ("Order
   * edited: "), which is the one line of this feature a merchant actually reads afterwards.
   */
  it("writes a readable entry when the edit it finished added and removed nothing", async () => {
    const { orderId, lineId } = await sold("Nothing Tee", 2);
    const id = crypto.randomUUID();
    refundHook.before = async () => {
      throw new UserError("The refund was declined.");
    };
    expect(await userError(editOrder(ctx.store.id, orderId, { id, additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] }, null))).toContain("The refund was declined.");

    // nothing was added, so the banner says exactly that and offers the same two ways out
    const found = await findUnfinishedEdit(ctx.store.id, orderId);
    expect(found).toMatchObject({ id, additions: [], addedTotal: 0, additionsRemovedSince: false, refunded: false });

    await editOrder(ctx.store.id, orderId, { id, additions: [], removals: [] }, null);
    expect((await db.event.findFirstOrThrow({ where: { subjectId: orderId, action: "edited" } })).message).toBe("Order edited: nothing was added or removed");
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
    expect((await orderView(orderId)).unfinishedEdit).toBeNull();
  });

  /**
   * The banner's claim is about the order as it stands, and an unapplied edit can be outlived by a
   * later one: nothing stops a second edit removing the line the first one added. Reading the
   * quantity the first transaction wrote, the banner went on saying the item was on the order and
   * that the customer owed for it, both untrue.
   */
  it("stops claiming the items it added once a later edit takes them back off", async () => {
    const { orderId, lineId } = await sold("Ghost Tee", 2);
    const mug = await makeVariant("Ghost Mug", { price: 1300, available: 6 });

    const id = await interrupt(orderId, [{ variantId: mug.id, quantity: 1 }], [{ lineItemId: lineId, quantity: 1 }]);
    expect(await findUnfinishedEdit(ctx.store.id, orderId)).toMatchObject({ additions: [{ name: "Ghost Mug", quantity: 1 }], addedTotal: 1300, additionsRemovedSince: false });

    // a second edit takes the mug the first one added straight back off
    const addedLine = (await lineRows(orderId)).find((l) => l.orderEditId === id)!;
    await edit(orderId, { additions: [], removals: [{ lineItemId: addedLine.id, quantity: 1 }] });
    expect((await db.lineItem.findUniqueOrThrow({ where: { id: addedLine.id } })).currentQuantity).toBe(0);

    const found = await findUnfinishedEdit(ctx.store.id, orderId);
    expect(found).toMatchObject({ id, additions: [], addedTotal: 0, additionsRemovedSince: true, refunded: false });
    expect((await orderView(orderId)).unfinishedEdit).toMatchObject({ id, additions: [], addedTotal: 0, additionsRemovedSince: true });
  });
});

// ───────────── more than one location ─────────────

describe("a store with a second location", () => {
  it("routes an added line to a location that has it instead of refusing it where the order sits", async () => {
    const second = await db.location.create({ data: { storeId: ctx.store.id, name: "Second shelf", countryCode: "US", fulfillmentPriority: 5 } });
    const orderIds: string[] = [];
    try {
      const { orderId } = await sold("Two Sites Tee", 1);
      orderIds.push(orderId);
      const openFo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId } });
      expect(openFo.assignedLocationId).toBe(ctx.location.id);

      // stocked only at the shelf the order's fulfillment order is not at
      const far = await makeVariant("Far Mug", { price: 700, available: 6, locationId: second.id });
      const plan = await previewOrderEdit(ctx.store.id, orderId, { additions: [{ variantId: far.id, quantity: 2 }], removals: [] });
      expect(plan.errors).toEqual([]);

      await edit(orderId, { additions: [{ variantId: far.id, quantity: 2 }] });
      const added = (await lineRows(orderId)).find((l) => l.variantId === far.id)!;
      const foLine = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: added.id }, include: { fulfillmentOrder: true } });
      // a shipment of its own, from the shelf that can actually send it
      expect(foLine.fulfillmentOrder.id).not.toBe(openFo.id);
      expect(foLine.fulfillmentOrder).toMatchObject({ status: "OPEN", deliveryMethodType: "SHIPPING", assignedLocationId: second.id });
      const there = await db.inventoryLevel.findUniqueOrThrow({ where: { inventoryItemId_locationId: { inventoryItemId: far.inventoryItemId, locationId: second.id } } });
      expect([there.available, there.committed]).toEqual([4, 2]);
      expect(await db.inventoryLevel.count({ where: { inventoryItemId: far.inventoryItemId, locationId: ctx.location.id, NOT: { available: 0 } } })).toBe(0);

      // an item no location can supply still joins the order's open shipment rather than opening one
      // for nothing: CONTINUE means the merchant has said oversellling is fine
      const nowhere = await makeVariant("Nowhere Mug", { price: 400, available: 0, policy: "CONTINUE" });
      await edit(orderId, { additions: [{ variantId: nowhere.id, quantity: 1 }] });
      const oversold = (await lineRows(orderId)).find((l) => l.variantId === nowhere.id)!;
      const oversoldFo = await db.fulfillmentOrderLineItem.findFirstOrThrow({ where: { lineItemId: oversold.id }, include: { fulfillmentOrder: true } });
      expect(oversoldFo.fulfillmentOrderId).toBe(openFo.id);
      expect((await level(nowhere)).available).toBe(-1);
      expect(await db.fulfillmentOrder.count({ where: { orderId } })).toBe(2);
    } finally {
      await db.order.deleteMany({ where: { id: { in: orderIds } } });
      await db.location.delete({ where: { id: second.id } });
    }
  });
});

// ───────────── guards ─────────────

describe("what an edit refuses", () => {
  it("refuses a cancelled order, an archived one and another store's", async () => {
    const { orderId } = await sold("Guard Tee", 1);
    const extra = await makeVariant("Guard Mug", { price: 500 });
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }, other.store.id))).toBe("Order not found");

    await setOrdersArchived(ctx.store.id, [orderId], true, null);
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }))).toBe("Unarchive this order before editing it");
    await setOrdersArchived(ctx.store.id, [orderId], false, null);

    await cancelOrder(ctx.store.id, orderId, { reason: "STAFF", refund: true, restock: true, notifyCustomer: false }, null);
    expect(await userError(edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] }))).toBe("Cancelled orders can't be edited");
  });

  it("refuses a DENY variant that is short of stock, and writes nothing at all", async () => {
    const { orderId } = await sold("Deny Tee", 1);
    const short = await makeVariant("Deny Mug", { price: 700, available: 1 });
    const before = await level(short);
    expect(await userError(edit(orderId, { additions: [{ variantId: short.id, quantity: 4 }] }))).toBe("Only 1 of Deny Mug available");
    expect(await db.orderEdit.count({ where: { orderId } })).toBe(0);
    expect((await level(short)).available).toBe(before.available);
    expect((await lineRows(orderId)).filter((l) => l.orderEditId)).toHaveLength(0);
  });

  it("lets a CONTINUE variant oversell, as the storefront would", async () => {
    const { orderId } = await sold("Oversell Tee", 1);
    const oversell = await makeVariant("Oversell Mug", { price: 700, available: 1, policy: "CONTINUE" });
    await edit(orderId, { additions: [{ variantId: oversell.id, quantity: 3 }] });
    expect((await level(oversell)).available).toBe(-2);
  });

  it("refuses an edit that asks for nothing", async () => {
    const { orderId } = await sold("Nothing Tee", 1);
    expect(await userError(edit(orderId, { additions: [], removals: [] }))).toBe("Add or remove at least one item");
  });

  it("refuses an edit whose units have shipped since the plan was made, in both places that check", async () => {
    const { orderId, lineId } = await sold("Race Tee", 2);
    // the plan the screen shows is made here…
    const plan = await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [{ lineItemId: lineId, quantity: 2 }] });
    expect(plan.errors).toEqual([]);
    // …and a shipment goes out before it is saved
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Race Tee can't be removed: it has shipped or is on a return");
    const line = await db.lineItem.findUniqueOrThrow({ where: { id: lineId } });
    expect(line).toMatchObject({ currentQuantity: 2, refundedQuantity: 0, fulfilledQuantity: 2 });

    // the same guard again inside the refund, for the window between the edit's transactions: the
    // plan the merchant saw is the contract, and a shipment in that window voids it
    const refusal = createRefund(
      ctx.store.id,
      orderId,
      { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL" }], amount: null, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
      null,
      { expectFulfilled: { [lineId]: 0 } },
    );
    expect(await userError(refusal)).toBe("Race Tee has been fulfilled since this was prepared.");
    expect(await db.refund.count({ where: { orderId } })).toBe(0);
  });

  it("leaves the units a live return is holding where they are", async () => {
    const { orderId, lineId } = await sold("Return Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2, reason: "UNWANTED" }], note: null, requested: false }, null);

    // 3 ordered, 2 shipped and on their way back: only the unshipped one can come off
    const state = await getOrderEditState(ctx.store.id, orderId);
    expect(state.lines[0]).toMatchObject({ quantity: 3, fulfilledQuantity: 2, removable: 1 });
    expect(await userError(edit(orderId, { removals: [{ lineItemId: lineId, quantity: 2 }] }))).toBe("Only 1 of Return Tee can be removed");
    await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 2, fulfilledQuantity: 2, refundedQuantity: 1 });
    expect(await db.return.count({ where: { orderId, status: "OPEN" } })).toBe(1);
  });

  it("still offers the unshipped unit once a return's refund has settled the shipped ones", async () => {
    const { orderId, lineId } = await sold("Settled Tee", 3);
    await fulfil(orderId, [{ lineItemId: lineId, quantity: 2 }]);
    const created = await createReturn(ctx.store.id, orderId, { lines: [{ lineItemId: lineId, quantity: 2, reason: "UNWANTED" }], note: null, requested: false }, null);
    await createRefund(
      ctx.store.id,
      orderId,
      { returnId: created.id, lines: [{ lineItemId: lineId, quantity: 2, restockType: "NO_RESTOCK" }], amount: 5000, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
      null,
    );

    // the state a settled return leaves: currentQuantity is now *below* fulfilledQuantity, and the
    // return holds units the refund has already taken off the line. Neither makes the third unit —
    // never shipped, still on the open fulfillment order — any less removable.
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ quantity: 3, currentQuantity: 1, fulfilledQuantity: 2, refundedQuantity: 2 });
    const state = await getOrderEditState(ctx.store.id, orderId);
    expect(state.lines[0]).toMatchObject({ quantity: 1, fulfilledQuantity: 2, removable: 1 });
    expect((await previewOrderEdit(ctx.store.id, orderId, { additions: [], removals: [{ lineItemId: lineId, quantity: 1 }] })).errors).toEqual([]);

    await edit(orderId, { removals: [{ lineItemId: lineId, quantity: 1 }] });
    expect(await db.lineItem.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ currentQuantity: 0, refundedQuantity: 3 });
  });
});

// ───────────── webhooks ─────────────

describe("webhooks", () => {
  afterEach(async () => {
    const queued = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, select: { jobId: true } });
    await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
    await db.job.deleteMany({ where: { id: { in: queued.map((q) => q.jobId).filter((id): id is string => Boolean(id)) } } });
  });

  it("emits order_edits/create once and orders/updated exactly once, however many transactions it took", async () => {
    // an endpoint that is never called: the delivery rows are what this test is about
    const subs = [
      await createSubscription(ctx.store.id, { topic: "ORDER_EDITS_CREATE", uri: "http://127.0.0.1:9/edits", enabled: true }),
      await createSubscription(ctx.store.id, { topic: "ORDERS_UPDATED", uri: "http://127.0.0.1:9/updated", enabled: true }),
      await createSubscription(ctx.store.id, { topic: "REFUNDS_CREATE", uri: "http://127.0.0.1:9/refunds", enabled: true }),
    ];
    try {
      const { orderId, lineId } = await sold("Hook Tee", 2);
      const extra = await makeVariant("Hook Mug", { price: 1300 });
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      const result = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], removals: [{ lineItemId: lineId, quantity: 1 }] });
      const rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      const topics = rows.map((r) => topicWire(r.topic));
      // one edit, one refund, and — the guarantee — one single orders/updated for the whole save
      expect(topics.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(topics.filter((t) => t === "order_edits/create")).toHaveLength(1);
      expect(topics.filter((t) => t === "refunds/create")).toHaveLength(1);

      const envelope = rows.find((r) => topicWire(r.topic) === "order_edits/create")!.payload as unknown as { data: Record<string, unknown> };
      expect(envelope.data).toMatchObject({
        id: result.orderEditId,
        orderId,
        currencyCode: "USD",
        addedTotal: 1300,
        removedTotal: 2500,
        refundId: result.refundId,
        refundedAmount: 2500,
        orderTotalOutstanding: 1300,
      });
      expect((envelope.data.addedLineItems as Record<string, unknown>[])[0]).toMatchObject({ quantity: 1, originalUnitPrice: 1300, title: "Hook Mug" });
      expect((envelope.data.removedLineItems as Record<string, unknown>[])[0]).toMatchObject({ lineItemId: lineId, quantity: 1, restockType: "CANCEL" });
      // nothing secret travels — the whole deny-list, the way the webhooks and returns suites hold it
      const json = JSON.stringify(envelope);
      for (const secret of NEVER_SENT) expect(json, `the order_edits/create payload mentions ${secret}`).not.toContain(secret);
    } finally {
      for (const s of subs) await deleteSubscription(ctx.store.id, s.subscription.id, null);
    }
  });

  it("never calls a removal a shipment, and still says the money moved", async () => {
    // every topic the platform emits, so a topic that should not have gone out is visible here
    const subs = [];
    for (const topic of EMITTED_TOPICS) subs.push(await createSubscription(ctx.store.id, { topic, uri: `http://127.0.0.1:9/${topic.toLowerCase()}`, enabled: true }));
    const sent = async () => {
      const rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      return rows.map((r) => topicWire(r.topic));
    };
    try {
      const { orderId, lineId } = await sold("Ladder Tee", 2);
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      // one unit really ships: that is progress, and it gets the specific topic instead of an update
      await fulfil(orderId, [{ lineItemId: lineId, quantity: 1 }]);
      const shipping = await sent();
      expect(shipping).toContain("orders/partially_fulfilled");
      expect(shipping).not.toContain("orders/updated");
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      // now the last *unshipped* unit is refunded off. Nothing ships, so nothing is fulfilled —
      // although the derived status rises to FULFILLED, because nothing remains to ship.
      await createRefund(
        ctx.store.id,
        orderId,
        { lines: [{ lineItemId: lineId, quantity: 1, restockType: "CANCEL" }], amount: null, notifyCustomer: false, idempotencyKey: crypto.randomUUID() },
        null,
      );
      expect((await orderRow(orderId)).fulfillmentStatus).toBe("FULFILLED");
      const removing = await sent();
      expect(removing).not.toContain("orders/fulfilled");
      expect(removing).not.toContain("orders/partially_fulfilled");
      // and the update the false shipment topic used to swallow: financialStatus, totalRefunded and
      // currentTotalPrice all moved, and orders/updated is the only topic that carries them
      expect(removing.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(removing.filter((t) => t === "refunds/create")).toHaveLength(1);

      // the same through an edit's removal half
      const { orderId: editedId, lineId: editedLine } = await sold("Ladder Mug", 2, { price: 1200 });
      await fulfil(editedId, [{ lineItemId: editedLine, quantity: 1 }]);
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
      await edit(editedId, { removals: [{ lineItemId: editedLine, quantity: 1 }] });
      const edited = await sent();
      expect(edited).not.toContain("orders/fulfilled");
      expect(edited.filter((t) => t === "orders/updated")).toHaveLength(1);
      expect(edited.filter((t) => t === "order_edits/create")).toHaveLength(1);
    } finally {
      for (const s of subs) await deleteSubscription(ctx.store.id, s.subscription.id, null);
    }
  });
});

// ───────────── notification ─────────────

describe("notifying the customer", () => {
  it("queues one ORDER_EDITED email when asked, and none when not", async () => {
    const { orderId } = await sold("Email Tee", 1);
    const extra = await makeVariant("Email Mug", { price: 600 });
    const quiet = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }] });
    expect(await db.job.count({ where: { storeId: ctx.store.id, type: "SEND_EMAIL", uniqueKey: `order-edited:${quiet.orderEditId}` } })).toBe(0);

    const loud = await edit(orderId, { additions: [{ variantId: extra.id, quantity: 1 }], notifyCustomer: true });
    const job = await db.job.findFirstOrThrow({ where: { storeId: ctx.store.id, uniqueKey: `order-edited:${loud.orderEditId}` } });
    expect(job.payload).toMatchObject({ kind: "ORDER_EDITED", orderId, orderEditId: loud.orderEditId });
    await db.job.deleteMany({ where: { storeId: ctx.store.id, type: "SEND_EMAIL" } });
  });

  it("names the postage it charged instead of asserting items that were never added", async () => {
    /*
     * The email builds its "Added to your order" list from `OrderEdit.lineItems`, and `addedTotal`
     * now carries the postage too — so a shipping-only edit used to mail a "Here's what changed"
     * with nothing listed under it and "$7.00 is still to pay for the items that were added". The
     * notification checkbox is on by default whenever the order has an address, so that was the
     * ordinary path, not an opt-in.
     */
    const since = Date.now() - 1;
    const { orderId } = await sold("Postage Only Tee", 1);
    const charged = await edit(orderId, { ...addShipping("Courier", 700), notifyCustomer: true });
    expect(charged.added.total).toBe(700);

    expect((await sendNotification({ kind: "ORDER_EDITED", orderId, orderEditId: charged.orderEditId }, null))?.status).toBe("SENT");
    const html = latestMailHtml(since, BUYER);
    expect(html).toContain("Your order has changed");
    // the postage is a row of its own, so the list adds up to the figure below it…
    expect(html).toContain("Added to your order");
    expect(html).toContain("Shipping");
    expect(html).toContain("$7.00");
    // …and the figure no longer claims to be for items
    expect(html).toContain("is still to pay for what was added to your order");
    expect(html).not.toContain("for the items that were added");

    // a mixed edit lists both halves, and they still come to the amount due
    const mug = await makeVariant("Mailed Mug", { price: 900 });
    const { orderId: mixedId, lineId } = await sold("Mixed Mail Tee", 2);
    const mixed = await edit(mixedId, {
      additions: [{ variantId: mug.id, quantity: 1 }],
      removals: [{ lineItemId: lineId, quantity: 1 }],
      shippingAdditions: [{ title: "Next day", price: 700 }],
      notifyCustomer: true,
    });
    expect((await sendNotification({ kind: "ORDER_EDITED", orderId: mixedId, orderEditId: mixed.orderEditId }, null))?.status).toBe("SENT");
    const mixedHtml = latestMailHtml(since, BUYER);
    expect(mixedHtml).toContain("Mailed Mug");
    expect(mixedHtml).toContain("Shipping");
    expect(mixedHtml).toContain("$9.00");
    expect(mixedHtml).toContain("$7.00");
    // $9.00 + $7.00, and the two rows above are now the whole of it (react-email splits the amount
    // from the sentence with an HTML comment, so the figure is asserted on its own)
    expect(mixed.added.total).toBe(1600);
    expect(mixedHtml).toContain("$16.00");
    expect(mixedHtml).toContain("is still to pay for what was added to your order");

    await db.job.deleteMany({ where: { storeId: ctx.store.id, type: "SEND_EMAIL" } });
    sweepDevMail(since, (to) => to.includes(BUYER));
  });
});

// ───────────── Settings › Notifications ─────────────

describe("the Order edited notification", () => {
  it("is listed, routable and previewable the way the settings screen needs", async () => {
    // the settings page renders NOTIFICATIONS group by group, and its editor route is reached by slug
    const info = NOTIFICATIONS.find((n) => n.kind === "ORDER_EDITED");
    expect(info).toMatchObject({ group: "orders", sent: true, audience: "customer", control: "toggle" });
    expect(SENDABLE_KINDS).toContain("ORDER_EDITED");
    expect(kindFromSlug(notificationSlug("ORDER_EDITED"))).toBe("ORDER_EDITED");
    // the editor's own draft schema: a ZodError here is what a kind missing from SENDABLE_KINDS looks like
    expect(saveNotificationSchema.parse({ kind: "ORDER_EDITED", enabled: true, subject: "", intro: "" }).kind).toBe("ORDER_EDITED");

    // the preview card: the real template, with the sample data the editor shows
    const preview = await renderNotificationPreview(ctx.store.id, "ORDER_EDITED", { subject: "", intro: "" });
    expect(preview.subject).toBe(`Order #1001 was updated`);
    expect(preview.html).toContain("Your order has changed");
    expect(preview.html).toContain("Added to your order");
    expect(preview.html).toContain("Removed from your order");
  });
});
