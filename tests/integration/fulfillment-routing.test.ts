import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { placeOrder, type PlaceOrderInput, type PlaceOrderLine, type PlaceOrderShipping } from "@/server/modules/orders/place";
import { cancelFulfillment, cancelOrder, createFulfillment, holdFulfillmentOrder, moveFulfillmentOrder } from "@/server/modules/orders/operations";
import { getOrderDetail } from "@/server/modules/orders/queries";
import { buildOrderView, loadOrderExtras } from "@/app/(platform)/store/[handle]/orders/[id]/_components/order-view";
import { clearWebhookCache } from "@/server/modules/webhooks/subscriptions-cache";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

/**
 * Re-routing a shipment: `moveFulfillmentOrder` (src/server/modules/orders/operations.ts).
 *
 * `FulfillmentOrder.assignedLocationId` used to be written once, at order creation, and never
 * again — so a merchant who had to ship from the other warehouse could only fulfil from the wrong
 * one and correct the stock by hand afterwards. What is pinned here is the move itself (the units
 * follow the shipment, both halves in one transaction), the timeline entry it leaves, the single
 * `orders/updated` a receiver hears, and every refusal — each one asserting that nothing moved,
 * because a refusal that has already shifted stock is worse than no feature at all.
 *
 * It is deliberately not in tests/integration/orders.test.ts: that suite is contested this wave.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** The second location of the store — every move in this file goes to or from it. */
let annex: { id: string; name: string };
let staff: { id: string; name: string };

const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Routing store");
  annex = await db.location.create({
    // priority 1: routing prefers the default location, so a placed order starts at the Warehouse
    data: { storeId: storeId(), name: "Annex", countryCode: "US", fulfillmentPriority: 1 },
    select: { id: true, name: true },
  });
  // createTestStore() makes no user, and the order timeline resolves a staff name from the User table
  const id = randomUUID();
  await db.user.create({ data: { id, name: "Ada Owner", email: `${id}@example.com`, updatedAt: new Date() } });
  staff = { id, name: "Ada Owner" };
});

afterAll(async () => {
  await ctx.cleanup();
  await db.user.delete({ where: { id: staff.id } });
});

const actor = () => ({ kind: "user", id: staff.id, name: staff.name }) as const;

// ───────────── fixtures ─────────────

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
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

const product = (over: Partial<ProductInput>): ProductInput => ({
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
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

/** A tracked single-variant product with stock at both locations. */
async function makeVariant(title: string, opts: { warehouse?: number; annex?: number; tracked?: boolean } = {}) {
  const { id } = await saveProduct(
    storeId(),
    null,
    product({
      title,
      variants: [
        variant({
          tracked: opts.tracked ?? true,
          inventory: [
            { locationId: ctx.location.id, available: opts.warehouse ?? 10 },
            { locationId: annex.id, available: opts.annex ?? 4 },
          ],
        }),
      ],
    }),
  );
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { product: true, inventoryItem: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

function line(v: Variant, quantity: number): PlaceOrderLine {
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

const STANDARD: PlaceOrderShipping = { title: "Standard", code: "standard", handle: null, deliveryMethodType: "SHIPPING", pickupLocationId: null, originalPrice: 500, discountedPrice: 500 };
const PICKUP: PlaceOrderShipping = { title: "Pickup", code: "pickup", handle: null, deliveryMethodType: "PICK_UP", pickupLocationId: null, originalPrice: 0, discountedPrice: 0 };

function orderInput(over: Partial<PlaceOrderInput> & Pick<PlaceOrderInput, "lines">): PlaceOrderInput {
  return {
    storeId: storeId(),
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: "buyer@example.com",
    phone: null,
    acceptsMarketing: false,
    shippingAddress: address,
    billingAddress: address,
    applications: [],
    allocations: [],
    shipping: STANDARD,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
    ...over,
  };
}

const place = (input: PlaceOrderInput) => db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });

/** Place an order for `quantity` units of a fresh variant and hand back its one fulfillment order. */
async function placedOrder(title: string, quantity = 2, over: Partial<PlaceOrderInput> = {}) {
  const v = await makeVariant(title);
  const { orderId } = await place(orderInput({ lines: [line(v, quantity)], ...over }));
  const fo = await db.fulfillmentOrder.findFirstOrThrow({ where: { orderId }, include: { lineItems: true } });
  return { v, orderId, fo };
}

// ───────────── readers ─────────────

const stockAt = async (inventoryItemId: string, locationId: string) => {
  const level = await db.inventoryLevel.findUnique({ where: { inventoryItemId_locationId: { inventoryItemId, locationId } } });
  return { available: level?.available ?? 0, committed: level?.committed ?? 0 };
};

/** [assigned location id, Warehouse stock, Annex stock] — the three facts every refusal must leave alone. */
async function placement(fulfillmentOrderId: string, inventoryItemId: string) {
  const fo = await db.fulfillmentOrder.findUniqueOrThrow({ where: { id: fulfillmentOrderId }, select: { assignedLocationId: true } });
  return [fo.assignedLocationId, await stockAt(inventoryItemId, ctx.location.id), await stockAt(inventoryItemId, annex.id)] as const;
}

const ledgerOf = (orderId: string) =>
  db.inventoryAdjustment.findMany({ where: { storeId: storeId(), referenceDocumentUri: `order:${orderId}` }, orderBy: { createdAt: "asc" } });

const relocations = (orderId: string) =>
  db.event.findMany({ where: { storeId: storeId(), subjectType: "ORDER", subjectId: orderId, action: "fulfillment_relocated" }, orderBy: { createdAt: "asc" } });

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, "expected a UserError").toBeInstanceOf(UserError);
  return (e as Error).message;
}

/**
 * One refused move, with the assertion that matters about a refusal: the shipment is where it was
 * and both shelves hold exactly what they held. Read *before* the call, because a refusal that has
 * already moved half the units is the failure mode this whole file is guarding.
 */
async function refusal(fulfillmentOrderId: string, inventoryItemId: string, run: () => Promise<unknown>) {
  const before = await placement(fulfillmentOrderId, inventoryItemId);
  const message = await userError(run());
  expect(await placement(fulfillmentOrderId, inventoryItemId)).toEqual(before);
  return message;
}

/** The order page's own view model, which is what draws the Move control and the timeline. */
async function orderView(orderId: string) {
  const detail = await getOrderDetail(storeId(), orderId);
  if (!detail) throw new Error(`no order ${orderId}`);
  const extras = await loadOrderExtras(storeId(), detail.order);
  return buildOrderView(detail, {
    handle: "demo",
    timeZone: "UTC",
    imageFor: extras.imageFor,
    customerOrdinal: extras.customerOrdinal,
    draftOrder: extras.draftOrder,
    disputes: extras.disputes,
    locations: extras.locations,
  });
}

describe("moving a fulfillment order to another location", () => {
  it("moves the shipment and its committed units, leaves one ledger group, one timeline entry and one orders/updated", async () => {
    const { v, orderId, fo } = await placedOrder("Relocated Tee");
    const item = v.inventoryItemId;
    expect(fo.assignedLocationId).toBe(ctx.location.id);
    expect(await stockAt(item, ctx.location.id)).toEqual({ available: 8, committed: 2 });
    expect(await stockAt(item, annex.id)).toEqual({ available: 4, committed: 0 });
    const before = new Set((await ledgerOf(orderId)).map((r) => r.id));

    const subscription = await db.webhookSubscription.create({
      data: { storeId: storeId(), topic: "ORDERS_UPDATED", uri: "https://receiver.example/hook", sharedSecret: "not-a-real-secret", secretLast4: "0000" },
    });
    clearWebhookCache();

    try {
      await moveFulfillmentOrder(storeId(), fo.id, annex.id, actor());

      // the shipment is at the annex, and the units it holds are committed there
      expect((await db.fulfillmentOrder.findUniqueOrThrow({ where: { id: fo.id } })).assignedLocationId).toBe(annex.id);
      expect(await stockAt(item, ctx.location.id)).toEqual({ available: 10, committed: 0 });
      expect(await stockAt(item, annex.id)).toEqual({ available: 2, committed: 2 });

      // one ledger group for both halves: the units left one shelf and arrived on the other
      const moved = (await ledgerOf(orderId)).filter((r) => !before.has(r.id));
      expect(new Set(moved.map((r) => r.groupId)).size).toBe(1);
      expect(moved.map((r) => [r.locationId === annex.id ? "Annex" : "Warehouse", r.name, r.delta, r.reason, r.userId]).sort()).toEqual(
        [
          ["Annex", "AVAILABLE", -2, "ORDER_PLACED", staff.id],
          ["Annex", "COMMITTED", 2, "ORDER_PLACED", staff.id],
          ["Warehouse", "AVAILABLE", 2, "ORDER_LINE_REMOVED", staff.id],
          ["Warehouse", "COMMITTED", -2, "ORDER_LINE_REMOVED", staff.id],
        ].sort(),
      );
      // every row records what the level held afterwards, so the ledger reads as a running total
      expect(moved.map((r) => r.quantityAfterChange).sort((a, b) => a - b)).toEqual([0, 2, 2, 10]);

      // the timeline says where it went and who moved it, and the card follows the shipment
      const events = await relocations(orderId);
      expect(events.map((e) => [e.message, e.userId, e.attributeToUser, e.attributeToApp])).toEqual([
        ["Fulfillment moved from Warehouse to Annex", staff.id, true, false],
      ]);
      const view = await orderView(orderId);
      expect(view.timeline[0]).toMatchObject({ message: "Fulfillment moved from Warehouse to Annex", userName: "Ada Owner", comment: false });
      expect(view.fulfillmentOrders.map((f) => [f.locationName, f.moveTargets.map((l) => l.name)])).toEqual([["Annex", ["Warehouse"]]]);

      // a move touches no money and no fulfillment status, so orders/updated is the only topic for it
      expect(await db.webhookDelivery.count({ where: { storeId: storeId(), topic: "ORDERS_UPDATED" } })).toBe(1);
    } finally {
      await db.webhookDelivery.deleteMany({ where: { subscriptionId: subscription.id } });
      await db.webhookSubscription.delete({ where: { id: subscription.id } });
      clearWebhookCache();
    }
  });

  it("refuses the location it is already at, a deactivated one, and one belonging to another store", async () => {
    const { v, orderId, fo } = await placedOrder("Same Place Tee");
    const item = v.inventoryItemId;

    expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, ctx.location.id, actor()))).toMatch(/already at/i);
    expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, "no-such-location", actor()))).toMatch(/Location not found/);

    const other = await createTestStore("Somebody else's store");
    try {
      expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, other.location.id, actor()))).toMatch(/Location not found/);
    } finally {
      await other.cleanup();
    }

    await db.location.update({ where: { id: annex.id }, data: { isActive: false, deactivatedAt: new Date() } });
    try {
      expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/deactivated/i);
      // and the card stops offering a location the merchant has just switched off
      expect((await orderView(orderId)).fulfillmentOrders.map((f) => f.moveTargets)).toEqual([[]]);
    } finally {
      await db.location.update({ where: { id: annex.id }, data: { isActive: true, deactivatedAt: null } });
    }

    expect(await relocations(orderId)).toEqual([]);
  });

  it("refuses a held shipment until the hold is released", async () => {
    const { v, orderId, fo } = await placedOrder("Held Tee");
    await holdFulfillmentOrder(storeId(), fo.id, "INCORRECT_ADDRESS", null, staff.id);

    expect(await refusal(fo.id, v.inventoryItemId, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/hold/i);
    expect(await relocations(orderId)).toEqual([]);
    expect((await orderView(orderId)).fulfillmentOrders.map((f) => f.moveTargets)).toEqual([[]]);
  });

  it("refuses a shipment that has already been fulfilled from where it is, cancelled parcel or not", async () => {
    const { v, orderId, fo } = await placedOrder("Half Shipped Tee");
    const item = v.inventoryItemId;
    const fulfillment = await createFulfillment(
      storeId(),
      orderId,
      { fulfillmentOrderId: fo.id, lines: [{ fulfillmentOrderLineItemId: fo.lineItems[0].id, quantity: 1 }], notifyCustomer: false },
      staff.id,
    );
    expect((await db.fulfillmentOrder.findUniqueOrThrow({ where: { id: fo.id } })).status).toBe("IN_PROGRESS");

    expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/fulfilled/i);
    expect((await orderView(orderId)).fulfillmentOrders.map((f) => f.moveTargets)).toEqual([[]]);

    // and still after the parcel is cancelled: those units were picked at the old location once,
    // so where they go back is a restock decision and not a re-route
    await cancelFulfillment(storeId(), fulfillment.id, staff.id);
    expect(await refusal(fo.id, item, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/fulfilled/i);
    expect(await relocations(orderId)).toEqual([]);
    expect((await orderView(orderId)).fulfillmentOrders.map((f) => f.moveTargets)).toEqual([[]]);
  });

  it("refuses a pickup shipment, because the counter is the delivery method and not a routing choice", async () => {
    const { v, orderId, fo } = await placedOrder("Collected Tee", 2, { shipping: { ...PICKUP, pickupLocationId: ctx.location.id } });
    expect(fo.deliveryMethodType).toBe("PICK_UP");

    expect(await refusal(fo.id, v.inventoryItemId, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/pickup/i);
    expect(await relocations(orderId)).toEqual([]);
    // and the card never offers it either
    const view = await orderView(orderId);
    expect(view.fulfillmentOrders.map((f) => f.moveTargets)).toEqual([[]]);
  });

  it("refuses a shipment whose own status has closed it, with nothing fulfilled from it at all", async () => {
    // CLOSED and CANCELLED share the fulfilled-from-here message with IN_PROGRESS, and no ordinary
    // flow reaches them with units still open — so the status is set directly, which is exactly what
    // the service's re-read under the lock sees when something else closes a shipment mid-page.
    const { v, orderId, fo } = await placedOrder("Closed Tee");
    for (const status of ["CLOSED", "CANCELLED"] as const) {
      await db.fulfillmentOrder.update({ where: { id: fo.id }, data: { status } });
      expect(await refusal(fo.id, v.inventoryItemId, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/fulfilled/i);
    }
    await db.fulfillmentOrder.update({ where: { id: fo.id }, data: { status: "OPEN" } });
    expect(await relocations(orderId)).toEqual([]);
  });

  it("refuses a cancelled order, whose units are back on the shelf and owed to nobody", async () => {
    const { v, orderId, fo } = await placedOrder("Called Off Tee");
    // no refund to settle and nothing to notify: this is about the routing guard, not the cancellation
    await cancelOrder(storeId(), orderId, { reason: "CUSTOMER", refund: false, restock: true, notifyCustomer: false }, staff.id);
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { cancelledAt: true } })).cancelledAt).not.toBeNull();

    // the cancellation guard comes before the status one, so this is the sentence a merchant sees
    expect(await refusal(fo.id, v.inventoryItemId, () => moveFulfillmentOrder(storeId(), fo.id, annex.id, actor()))).toMatch(/cancelled/i);
    expect(await relocations(orderId)).toEqual([]);
    // and the card offers nothing to move to, on the same rule read off the page's own data
    expect((await orderView(orderId)).fulfillmentOrders.map((f) => f.moveTargets)).toEqual([]);
  });

  it("refuses a fulfillment order of another store, and one that does not exist", async () => {
    const other = await createTestStore("Neighbour store");
    try {
      const { fo } = await placedOrder("Tenancy Tee");
      expect(await userError(moveFulfillmentOrder(other.store.id, fo.id, other.location.id, actor()))).toMatch(/Fulfillment not found/);
      expect(await userError(moveFulfillmentOrder(storeId(), "no-such-fulfillment-order", annex.id, actor()))).toMatch(/Fulfillment not found/);
    } finally {
      await other.cleanup();
    }
  });
});
