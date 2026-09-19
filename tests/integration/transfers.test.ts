import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { getLocation, locationTransitSummary, saveLocation, setLocationActive } from "@/server/modules/locations";
import { setInventoryAvailable } from "@/server/modules/inventory";
import {
  cancelTransfer,
  completeTransfer,
  createTransfer,
  getTransferDetail,
  listTransfers,
  receiveTransferItems,
  reopenTransfer,
  searchTransferItems,
  shipTransfer,
  submitTransfer,
  transferAvailability,
  updateTransfer,
} from "@/server/modules/inventory/transfers";
import { placeOrder, type PlaceOrderInput } from "@/server/modules/orders/place";
import { createFulfillment } from "@/server/modules/orders/operations";
import { createSubscription, deleteSubscription } from "@/server/modules/webhooks";
import { topicWire } from "@/server/modules/webhooks/topics";
import { listActivity } from "@/server/modules/staff/activity";
import { subjectPath, subjectResource } from "@/server/modules/staff/activity-subjects";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

/**
 * Inventory transfers against the real database (docs/PLAN.md Appendix R).
 *
 * The point of the area, and so of this file: units are conserved. Whatever leaves the origin
 * arrives, goes home or is written off, `incoming` is never left stranded at a destination, and no
 * movement happens anywhere but inside `moveInventory` under `transfer:<id>`.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let other: Awaited<ReturnType<typeof createTestStore>>;
/** The second location — made through the same service Settings › Locations calls. */
let shop: { id: string; name: string };
const STAFF = "staff-user-transfers";

beforeAll(async () => {
  ctx = await createTestStore("Transfers");
  other = await createTestStore("Other Transfers");
  const created = await saveLocation(ctx.store.id, null, { name: "Shop", countryCode: "US" });
  shop = { id: created.id, name: created.name };
});

afterAll(async () => {
  // transfers and fulfillment orders hold a location with ON DELETE RESTRICT, so both go before
  // the organization
  await db.order.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await db.inventoryTransfer.deleteMany({ where: { storeId: { in: [ctx.store.id, other.store.id] } } });
  await ctx.cleanup();
  await other.cleanup();
});

// ───────────── builders ─────────────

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

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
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

/** A tracked variant with `available` units at the origin (the store's default "Warehouse"). */
async function makeVariant(title: string, opts: { available?: number; tracked?: boolean; storeId?: string; locationId?: string } = {}) {
  const storeId = opts.storeId ?? ctx.store.id;
  const locationId = opts.locationId ?? ctx.location.id;
  const tracked = opts.tracked ?? true;
  const { id } = await saveProduct(storeId, null, product({ title, variants: [variant({ tracked, sku: title.replace(/\s+/g, "-").toUpperCase(), inventory: tracked ? [{ locationId, available: opts.available ?? 10 }] : [] })] }));
  return db.productVariant.findFirstOrThrow({ where: { productId: id }, include: { inventoryItem: true, product: true } });
}
type Variant = Awaited<ReturnType<typeof makeVariant>>;

const origin = () => ctx.location;

async function draft(lines: { variant: Variant; quantity: number }[], over: Record<string, unknown> = {}) {
  return createTransfer(
    ctx.store.id,
    {
      originLocationId: origin().id,
      destinationLocationId: shop.id,
      lines: lines.map((l) => ({ variantId: l.variant.id, quantity: l.quantity })),
      ...over,
    },
    STAFF,
  );
}

/** The level columns that matter here, at one location, for one item. */
async function level(inventoryItemId: string, locationId: string) {
  const row = await db.inventoryLevel.findUnique({ where: { inventoryItemId_locationId: { inventoryItemId, locationId } } });
  const l = row ?? { available: 0, committed: 0, reserved: 0, incoming: 0, damaged: 0, safetyStock: 0, qualityControl: 0 };
  return {
    available: l.available,
    incoming: l.incoming,
    damaged: l.damaged,
    // Appendix D, and the comment on model InventoryLevel: `incoming` is deliberately not a term
    onHand: l.available + l.committed + l.reserved + l.damaged + l.safetyStock + l.qualityControl,
  };
}

const ledger = (transferId: string) => db.inventoryAdjustment.findMany({ where: { storeId: ctx.store.id, referenceDocumentUri: `transfer:${transferId}` }, orderBy: { createdAt: "asc" } });

async function userError(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (e) {
    if (e instanceof UserError) return e.message;
    throw e;
  }
}

// ───────────── ship ─────────────

describe("shipping", () => {
  it("takes the units off the origin and parks them as incoming at the destination", async () => {
    const tee = await makeVariant("Ship Tee", { available: 10 });
    const item = tee.inventoryItemId;
    const before = { from: await level(item, origin().id), to: await level(item, shop.id) };

    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    // drafting reserves nothing at all
    expect(await level(item, origin().id)).toEqual(before.from);

    const shipped = await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(shipped).toEqual({ status: "IN_TRANSIT", units: 4 });

    const from = await level(item, origin().id);
    const to = await level(item, shop.id);
    expect(from.available).toBe(before.from.available - 4);
    expect(from.onHand).toBe(before.from.onHand - 4);
    expect(to.incoming).toBe(before.to.incoming + 4);
    expect(to.available).toBe(before.to.available);
    // the whole point of parking them in `incoming`: nothing arrived, so nothing is on hand there
    expect(to.onHand).toBe(before.to.onHand);

    const rows = await ledger(transfer.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reason === "MOVEMENT_CREATED")).toBe(true);
    expect(new Set(rows.map((r) => r.groupId)).size).toBe(1);
    // the ledger names the actor, as setAvailable and every order path do
    expect(rows.every((r) => r.userId === STAFF)).toBe(true);
    expect(rows.find((r) => r.locationId === origin().id)).toMatchObject({ name: "AVAILABLE", delta: -4 });
    expect(rows.find((r) => r.locationId === shop.id)).toMatchObject({ name: "INCOMING", delta: 4 });

    const line = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0];
    expect(line.shippedQuantity).toBe(4);
  });

  it("shares one groupId across every line of one shipment", async () => {
    const a = await makeVariant("Group A", { available: 5 });
    const b = await makeVariant("Group B", { available: 5 });
    const transfer = await draft([
      { variant: a, quantity: 2 },
      { variant: b, quantity: 3 },
    ]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const rows = await ledger(transfer.id);
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => r.groupId)).size).toBe(1);
  });

  it("refuses when the origin is short, names the real number, and writes nothing at all", async () => {
    const tee = await makeVariant("Short Tee", { available: 3 });
    const item = tee.inventoryItemId;
    const transfer = await draft([{ variant: tee, quantity: 5 }]);
    const before = { from: await level(item, origin().id), to: await level(item, shop.id) };

    expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe(`Only 3 of Short Tee left at ${origin().name}`);

    // the whole transaction rolled back
    expect(await level(item, origin().id)).toEqual(before.from);
    expect(await level(item, shop.id)).toEqual(before.to);
    expect(await ledger(transfer.id)).toHaveLength(0);
    expect((await getTransferDetail(ctx.store.id, transfer.id))!.transfer.status).toBe("DRAFT");
  });

  it("refuses stock that was spent after the draft was written, and names what is really left", async () => {
    // the scenario the short-origin case above cannot reach: the draft was written against stock the
    // store really had, and the shop sold most of it while the transfer sat in the drafts list
    const tee = await makeVariant("Sold Meanwhile Tee", { available: 10 });
    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    await setInventoryAvailable(ctx.store.id, { inventoryItemId: tee.inventoryItemId, locationId: origin().id, available: 3, userId: STAFF });

    expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe(`Only 3 of Sold Meanwhile Tee left at ${origin().name}`);
    expect(await ledger(transfer.id)).toHaveLength(0);
    expect(await level(tee.inventoryItemId, origin().id)).toMatchObject({ available: 3 });
    expect(await level(tee.inventoryItemId, shop.id)).toMatchObject({ incoming: 0 });
    expect((await getTransferDetail(ctx.store.id, transfer.id))!.transfer.status).toBe("DRAFT");
  });

  it("says out of stock rather than 'only 0' when the origin holds none", async () => {
    const tee = await makeVariant("Empty Tee", { available: 0 });
    const transfer = await draft([{ variant: tee, quantity: 1 }]);
    expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe(`Empty Tee is out of stock at ${origin().name}`);
  });

  it("refuses an item with no level row at the origin instead of creating one at −q", async () => {
    const tee = await makeVariant("Unstocked Tee", { available: 4 });
    const transfer = await draft([{ variant: tee, quantity: 1 }]);
    // stands in for an item that was never stocked here: moveInventory's upsert would happily
    // create the row at −1, and the CHECK constraints only guard the transfer's own columns
    await db.inventoryLevel.deleteMany({ where: { inventoryItemId: tee.inventoryItemId, locationId: origin().id } });

    expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe(`Unstocked Tee isn't stocked at ${origin().name}`);
    expect(await db.inventoryLevel.findUnique({ where: { inventoryItemId_locationId: { inventoryItemId: tee.inventoryItemId, locationId: origin().id } } })).toBeNull();
  });

  it("re-reads `tracked` at ship time: a variant untracked after drafting moves nothing", async () => {
    const tee = await makeVariant("Untracked Later", { available: 6 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    // what the product editor writes on every save; the draft was checked before this happened
    await db.inventoryItem.update({ where: { id: tee.inventoryItemId }, data: { tracked: false } });
    try {
      expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe("Untracked Later isn't tracked any more, so it has no stock to move");
      expect(await ledger(transfer.id)).toHaveLength(0);
      expect(await level(tee.inventoryItemId, origin().id)).toMatchObject({ available: 6 });
      expect((await getTransferDetail(ctx.store.id, transfer.id))!.transfer.status).toBe("DRAFT");
    } finally {
      await db.inventoryItem.update({ where: { id: tee.inventoryItemId }, data: { tracked: true } });
    }
  });

  it("re-reads both locations' isActive at ship time", async () => {
    const tee = await makeVariant("Closed Shop Tee", { available: 6 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    await setLocationActive(ctx.store.id, shop.id, false);
    try {
      expect(await userError(shipTransfer(ctx.store.id, transfer.id, STAFF))).toBe("Shop isn't active any more, so stock can't arrive there");
      expect(await ledger(transfer.id)).toHaveLength(0);
    } finally {
      await setLocationActive(ctx.store.id, shop.id, true);
    }
  });
});

// ───────────── receive ─────────────

describe("receiving", () => {
  it("writes three ledger rows in one movement and keeps the transfer open while a unit is out", async () => {
    const tee = await makeVariant("Receive Tee", { available: 10 });
    const item = tee.inventoryItemId;
    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;

    const result = await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 1 }] }, STAFF);
    expect(result).toMatchObject({ status: "PARTIALLY_RECEIVED", received: 2, rejected: 1, completed: false });

    const to = await level(item, shop.id);
    expect(to).toMatchObject({ available: 2, damaged: 1, incoming: 1 });

    const rows = (await ledger(transfer.id)).filter((r) => r.reason === "MOVEMENT_RECEIVED");
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.groupId)).size).toBe(1);
    expect(rows.map((r) => [r.name, r.delta]).sort()).toEqual(
      [
        ["AVAILABLE", 2],
        ["DAMAGED", 1],
        ["INCOMING", -3],
      ].sort(),
    );
    expect(rows.every((r) => r.locationId === shop.id && r.userId === STAFF)).toBe(true);
  });

  it("closes itself the moment the last outstanding unit is accounted for, leaving incoming at 0", async () => {
    const tee = await makeVariant("Closing Tee", { available: 10 });
    const item = tee.inventoryItemId;
    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;

    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 1 }] }, STAFF);
    const second = await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 1, rejectedQuantity: 0 }] }, STAFF);
    expect(second).toMatchObject({ status: "COMPLETED", completed: true });

    const detail = (await getTransferDetail(ctx.store.id, transfer.id))!;
    expect(detail.transfer.status).toBe("COMPLETED");
    expect(detail.transfer.completedAt).not.toBeNull();
    expect(detail.totals).toMatchObject({ shipped: 4, received: 3, rejected: 1, accounted: 4, outstanding: 0 });
    expect(await level(item, shop.id)).toMatchObject({ available: 3, damaged: 1, incoming: 0 });
    // conserved: 4 left the origin, 4 are at the destination (3 sellable, 1 damaged)
    expect((await level(item, origin().id)).onHand + (await level(item, shop.id)).onHand).toBe(10);
  });

  it("caps a receipt at what is still outstanding", async () => {
    const tee = await makeVariant("Capped Tee", { available: 10 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;

    expect(await userError(receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 1 }] }, STAFF))).toBe(
      "You can receive up to 2 of Capped Tee",
    );
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 0 }] }, STAFF);
    expect(await userError(receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 1, rejectedQuantity: 0 }] }, STAFF))).toBe(
      "This transfer is completed, so it can't be received",
    );
  });

  it("refuses a line id that belongs to another of the store's transfers", async () => {
    // the ids in a receipt come from the browser, and this is the one action that takes them: a line
    // of a neighbouring document must not be a way to move its stock through this transfer
    const a = await makeVariant("Neighbour A", { available: 5 });
    const b = await makeVariant("Neighbour B", { available: 5 });
    const mine = await draft([{ variant: a, quantity: 1 }]);
    const neighbour = await draft([{ variant: b, quantity: 1 }]);
    await shipTransfer(ctx.store.id, mine.id, STAFF);
    await shipTransfer(ctx.store.id, neighbour.id, STAFF);
    const foreignLineId = (await getTransferDetail(ctx.store.id, neighbour.id))!.transfer.lineItems[0].id;

    expect(await userError(receiveTransferItems(ctx.store.id, mine.id, { lines: [{ transferLineItemId: foreignLineId, receivedQuantity: 1, rejectedQuantity: 0 }] }, STAFF))).toBe(
      "Those items aren't on this transfer",
    );
    // neither document moved: the neighbour's unit is still on the truck and mine is untouched
    expect((await ledger(neighbour.id)).filter((r) => r.reason === "MOVEMENT_RECEIVED")).toHaveLength(0);
    expect(await level(b.inventoryItemId, shop.id)).toMatchObject({ incoming: 1, available: 0 });
    expect(await level(a.inventoryItemId, shop.id)).toMatchObject({ incoming: 1, available: 0 });
    expect((await getTransferDetail(ctx.store.id, mine.id))!.transfer.status).toBe("IN_TRANSIT");
  });

  it("receives two transfers of the same items at once, whichever order the panels send their lines in", async () => {
    // The lines in a receipt arrive in whatever order the browser built them, so two receipts into
    // the same destination would take the same InventoryLevel rows in opposite orders and could wait
    // on each other for ever (Postgres kills one with 40P01, and guarded() would not word it). Both
    // pre-lock those rows the way placeOrder does, so one simply waits for the other.
    const a = await makeVariant("Racing A", { available: 4 });
    const b = await makeVariant("Racing B", { available: 4 });
    const first = await draft([
      { variant: a, quantity: 1 },
      { variant: b, quantity: 1 },
    ]);
    const second = await draft([
      { variant: a, quantity: 1 },
      { variant: b, quantity: 1 },
    ]);
    await shipTransfer(ctx.store.id, first.id, STAFF);
    await shipTransfer(ctx.store.id, second.id, STAFF);
    const linesOf = async (transferId: string) => (await getTransferDetail(ctx.store.id, transferId))!.transfer.lineItems;
    const receipt = (lines: { id: string }[]) => ({ lines: lines.map((l) => ({ transferLineItemId: l.id, receivedQuantity: 1, rejectedQuantity: 0 })) });
    const firstLines = await linesOf(first.id);
    const secondLines = await linesOf(second.id);

    const [one, two] = await Promise.all([
      receiveTransferItems(ctx.store.id, first.id, receipt(firstLines), STAFF),
      // the same two items, named the other way round
      receiveTransferItems(ctx.store.id, second.id, receipt([...secondLines].reverse()), STAFF),
    ]);
    expect([one.completed, two.completed]).toEqual([true, true]);
    expect(await level(a.inventoryItemId, shop.id)).toMatchObject({ available: 2, incoming: 0 });
    expect(await level(b.inventoryItemId, shop.id)).toMatchObject({ available: 2, incoming: 0 });
    // and nothing was double-counted: two left each origin row, two arrived
    expect(await level(a.inventoryItemId, origin().id)).toMatchObject({ available: 2 });
  });

  it("still receives after the destination has been deactivated mid-flight", async () => {
    const tee = await makeVariant("Closed Arrival Tee", { available: 8 });
    const transfer = await draft([{ variant: tee, quantity: 3 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await setLocationActive(ctx.store.id, shop.id, false);
    try {
      const result = await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 3, rejectedQuantity: 0 }] }, STAFF);
      expect(result.completed).toBe(true);
      expect(await level(tee.inventoryItemId, shop.id)).toMatchObject({ available: 3, incoming: 0 });
    } finally {
      await setLocationActive(ctx.store.id, shop.id, true);
    }
  });
});

// ───────────── composing with the other stock movers ─────────────

const ADDRESS = {
  firstName: "Ada",
  lastName: "Buyer",
  company: null,
  address1: "1 Main St",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: "IL",
  country: null,
  countryCode: "US",
  zip: "62701",
  phone: null,
};

/** One unit of each variant, placed the way checkout places it, so the origin holds committed stock. */
async function placeTestOrder(variants: Variant[]): Promise<string> {
  const input: PlaceOrderInput = {
    storeId: ctx.store.id,
    currencyCode: "USD",
    taxesIncluded: false,
    taxExempt: false,
    email: `transfers-${randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    acceptsMarketing: false,
    shippingAddress: ADDRESS,
    billingAddress: ADDRESS,
    lines: variants.map((v) => ({
      key: v.id,
      variantId: v.id,
      productId: v.product.id,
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
      weightGrams: 200,
      inventoryItemId: v.inventoryItem.id,
      tracked: v.inventoryItem.tracked,
      inventoryPolicy: v.inventoryPolicy,
    })),
    applications: [],
    allocations: [],
    shipping: null,
    taxLines: [],
    payment: { kind: "manual", providerId: null, gatewayName: "Cash on Delivery (COD)" },
    sourceName: "web",
    paymentTaken: false,
  };
  const { orderId } = await db.$transaction((tx) => placeOrder(tx, input), { timeout: 60_000 });
  return orderId;
}

/** Fulfill one unit of each variant, naming the lines in exactly the order given. */
async function fulfillInOrder(orderId: string, variants: Variant[]) {
  const fo = await db.fulfillmentOrder.findFirstOrThrow({
    where: { orderId, status: { in: ["OPEN", "IN_PROGRESS"] } },
    include: { lineItems: { include: { lineItem: { select: { variantId: true } } } } },
  });
  return createFulfillment(
    ctx.store.id,
    orderId,
    { fulfillmentOrderId: fo.id, lines: variants.map((v) => ({ fulfillmentOrderLineItemId: fo.lineItems.find((l) => l.lineItem.variantId === v.id)!.id, quantity: 1 })), notifyCustomer: false },
    null,
  );
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a transfer shipping beside the other stock movers", () => {
  it("ships while the same two items are fulfilled, whichever order the fulfillment names them in", async () => {
    // The lock transfers take is not theirs: placing an order, editing one, fulfilling one, refunding
    // one, cancelling one and receiving a return all move several InventoryLevel rows in one
    // transaction, and they only compose if every one of them takes the rows in the same order.
    // Fulfillment took none at all — it walked the lines the browser posted — so a shipment and a
    // fulfillment at the same location for the same two SKUs could take the two rows the other way
    // round and Postgres would kill one with a 40P01. That is not a UserError, so guarded() lets it
    // through as "Something went wrong. Try again." and the staff member is told nothing true.
    const a = await makeVariant("Compose A", { available: 120 });
    const b = await makeVariant("Compose B", { available: 120 });
    // named to the fulfillment in the opposite order to the one lockStockRows takes them in
    const descending = [a, b].sort((x, y) => (x.inventoryItemId < y.inventoryItemId ? 1 : -1));

    // the window only opens when the fulfillment starts first: the transfer reaches its FOR UPDATE
    // well before a fulfillment reaches its first movement, so the shipment is staggered behind it
    for (const stagger of [0, 2, 3, 4, 5, 6, 8, 10]) {
      const orderId = await placeTestOrder([a, b]);
      const transfer = await draft([
        { variant: a, quantity: 1 },
        { variant: b, quantity: 1 },
      ]);
      const [fulfillment, shipped] = await Promise.all([
        fulfillInOrder(orderId, descending),
        wait(stagger).then(() => shipTransfer(ctx.store.id, transfer.id, STAFF)),
      ]);
      expect(fulfillment.totalQuantity, `stagger ${stagger}ms`).toBe(2);
      expect(shipped, `stagger ${stagger}ms`).toEqual({ status: "IN_TRANSIT", units: 2 });
    }

    // and every unit is where it should be: 8 rounds took 1 of each off the origin twice over
    for (const v of [a, b]) {
      expect(await level(v.inventoryItemId, origin().id)).toMatchObject({ available: 120 - 8 - 8 });
      expect(await level(v.inventoryItemId, shop.id)).toMatchObject({ incoming: 8, available: 0 });
    }
  });
});

// ───────────── the two unwinds ─────────────

describe("completing a short transfer", () => {
  it("writes the missing units off as shrinkage where they were lost", async () => {
    const tee = await makeVariant("Lost Tee", { available: 10 });
    const item = tee.inventoryItemId;
    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 0 }] }, STAFF);

    const completed = await completeTransfer(ctx.store.id, transfer.id, { note: null }, STAFF);
    expect(completed).toEqual({ status: "COMPLETED", lost: 2 });

    const to = await level(item, shop.id);
    expect(to).toMatchObject({ available: 2, damaged: 0, incoming: 0 });
    const shrink = (await ledger(transfer.id)).filter((r) => r.reason === "SHRINKAGE");
    expect(shrink).toHaveLength(1);
    expect(shrink[0]).toMatchObject({ name: "INCOMING", delta: -2, locationId: shop.id });
    // the store genuinely holds two fewer than it did
    expect((await level(item, origin().id)).onHand + to.onHand).toBe(8);

    const detail = (await getTransferDetail(ctx.store.id, transfer.id))!;
    expect(detail.events[0].message).toContain("2 items never received");
    expect(detail.events[0].message).toContain("shrinkage at Shop");
    // and the document agrees with the ledger: the two written-off units are not still in transit,
    // which is what the page's "Outstanding units count as incoming at Shop" sentence would claim
    expect(detail.totals.outstanding).toBe(0);
    expect((await listTransfers(ctx.store.id, { q: transfer.name })).rows[0].totals.outstanding).toBe(0);
    // they were never claimed to have arrived either: the lines still say 2 of 4 were received
    expect(detail.transfer.lineItems[0]).toMatchObject({ shippedQuantity: 4, receivedQuantity: 2, rejectedQuantity: 0 });
  });

  /**
   * There is no zero-outstanding case here because there cannot be one: `receiveTransferItems`
   * closes the transfer itself the moment the last unit is accounted for, and a shipment with no
   * lines is refused, so `completeTransfer` is only ever reached while units are still owed. The
   * `outstanding === 0` skip inside `unwind()` exists so the CompleteDialog's "every item has been
   * accounted for" wording stays honest, not because a caller can get there.
   */
  it("completes a transfer that is still owed units, then refuses to complete it twice", async () => {
    const tee = await makeVariant("Whole Tee", { available: 5 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 1, rejectedQuantity: 0 }] }, STAFF);
    const completed = await completeTransfer(ctx.store.id, transfer.id, { note: "closing the book" }, STAFF);
    expect(completed.lost).toBe(1);
    expect(await userError(completeTransfer(ctx.store.id, transfer.id, { note: null }, STAFF))).toBe("This transfer is completed, so it can't be completed");
  });
});

describe("cancelling", () => {
  it("sends the outstanding units home and leaves what arrived where it is", async () => {
    const tee = await makeVariant("Recalled Tee", { available: 10 });
    const item = tee.inventoryItemId;
    const transfer = await draft([{ variant: tee, quantity: 4 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 1, rejectedQuantity: 0 }] }, STAFF);

    const cancelled = await cancelTransfer(ctx.store.id, transfer.id, { note: "truck turned around" }, STAFF);
    expect(cancelled).toEqual({ status: "CANCELLED", returned: 3 });

    expect(await level(item, origin().id)).toMatchObject({ available: 9 });
    expect(await level(item, shop.id)).toMatchObject({ available: 1, incoming: 0 });
    const back = (await ledger(transfer.id)).filter((r) => r.reason === "MOVEMENT_CANCELED");
    expect(back).toHaveLength(2);
    expect(back.find((r) => r.locationId === origin().id)).toMatchObject({ name: "AVAILABLE", delta: 3 });
    expect(back.find((r) => r.locationId === shop.id)).toMatchObject({ name: "INCOMING", delta: -3 });
    // nothing was created or destroyed anywhere
    expect((await level(item, origin().id)).onHand + (await level(item, shop.id)).onHand).toBe(10);

    // the three that went home are not outstanding: `incoming` is 0 and the document has to say so
    const detail = (await getTransferDetail(ctx.store.id, transfer.id))!;
    expect(detail.totals.outstanding).toBe(0);
    expect((await listTransfers(ctx.store.id, { q: transfer.name })).rows[0].totals.outstanding).toBe(0);
    expect(detail.transfer.lineItems[0]).toMatchObject({ shippedQuantity: 4, receivedQuantity: 1, rejectedQuantity: 0 });
  });

  it("refuses a second cancel rather than moving the same stock twice", async () => {
    const tee = await makeVariant("Twice Cancelled", { available: 6 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    await cancelTransfer(ctx.store.id, transfer.id, { note: null }, STAFF);
    const after = await level(tee.inventoryItemId, origin().id);

    expect(await userError(cancelTransfer(ctx.store.id, transfer.id, { note: null }, STAFF))).toBe("This transfer is cancelled, so it can't be cancelled");
    expect(await level(tee.inventoryItemId, origin().id)).toEqual(after);
  });

  it("moves nothing when a draft is cancelled, because nothing moved", async () => {
    const tee = await makeVariant("Never Sent", { available: 6 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    const cancelled = await cancelTransfer(ctx.store.id, transfer.id, { note: null }, STAFF);
    expect(cancelled).toEqual({ status: "CANCELLED", returned: 0 });
    expect(await ledger(transfer.id)).toHaveLength(0);
    expect(await level(tee.inventoryItemId, origin().id)).toMatchObject({ available: 6 });
  });

  it("still cancels after the destination has been deactivated mid-flight", async () => {
    const tee = await makeVariant("Stranded Tee", { available: 7 });
    const transfer = await draft([{ variant: tee, quantity: 3 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    await setLocationActive(ctx.store.id, shop.id, false);
    try {
      expect(await cancelTransfer(ctx.store.id, transfer.id, { note: null }, STAFF)).toEqual({ status: "CANCELLED", returned: 3 });
      expect(await level(tee.inventoryItemId, shop.id)).toMatchObject({ incoming: 0 });
      expect(await level(tee.inventoryItemId, origin().id)).toMatchObject({ available: 7 });
    } finally {
      await setLocationActive(ctx.store.id, shop.id, true);
    }
  });
});

// ───────────── guards at creation and editing ─────────────

describe("what a transfer refuses to be", () => {
  it("refuses one location to itself, an inactive location, an untracked variant and a repeated line", async () => {
    const tee = await makeVariant("Guarded Tee", { available: 5 });
    // this one is refused by the schema both the form and the service parse, so the merchant sees it
    // as a field error on the destination select rather than as a toast
    await expect(
      createTransfer(ctx.store.id, { originLocationId: origin().id, destinationLocationId: origin().id, lines: [{ variantId: tee.id, quantity: 1 }] }, STAFF),
    ).rejects.toThrow(/two different locations/);

    await setLocationActive(ctx.store.id, shop.id, false);
    try {
      expect(await userError(draft([{ variant: tee, quantity: 1 }]))).toBe("Shop isn't active, so stock can't arrive there");
    } finally {
      await setLocationActive(ctx.store.id, shop.id, true);
    }

    const untracked = await makeVariant("Untracked Tee", { tracked: false });
    expect(await userError(draft([{ variant: untracked, quantity: 1 }]))).toBe("Untracked Tee isn't tracked, so it has no stock to move");

    expect(
      await userError(
        draft([
          { variant: tee, quantity: 1 },
          { variant: tee, quantity: 2 },
        ]),
      ),
    ).toMatch(/each product once/);
  });

  it("never finds another store's location or variant", async () => {
    const mine = await makeVariant("Mine Tee", { available: 5 });
    const theirs = await makeVariant("Theirs Tee", { available: 5, storeId: other.store.id, locationId: other.location.id });

    expect(
      await userError(
        createTransfer(ctx.store.id, { originLocationId: other.location.id, destinationLocationId: shop.id, lines: [{ variantId: mine.id, quantity: 1 }] }, STAFF),
      ),
    ).toMatch(/send from/);
    expect(await userError(draft([{ variant: theirs, quantity: 1 }]))).toBe("One of those products is no longer in this store");
    expect(await userError(shipTransfer(other.store.id, (await draft([{ variant: mine, quantity: 1 }])).id, STAFF))).toBe("Transfer not found");
  });

  it("only edits a draft, and names the status when it refuses", async () => {
    const tee = await makeVariant("Editable Tee", { available: 5 });
    const transfer = await draft([{ variant: tee, quantity: 1 }]);
    const body = { originLocationId: origin().id, destinationLocationId: shop.id, lines: [{ variantId: tee.id, quantity: 3 }] };

    await updateTransfer(ctx.store.id, transfer.id, body, STAFF);
    expect((await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].quantity).toBe(3);

    await submitTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await userError(updateTransfer(ctx.store.id, transfer.id, body, STAFF))).toBe("This transfer is pending, so its items can't be changed");

    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await userError(updateTransfer(ctx.store.id, transfer.id, body, STAFF))).toBe("This transfer is in transit, so its items can't be changed");
    expect(await userError(submitTransfer(ctx.store.id, transfer.id, STAFF))).toBe("This transfer is in transit, so it can't be marked as pending");

    // and the two terminal statuses, which the same refusal has to name rather than fall through
    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 3, rejectedQuantity: 0 }] }, STAFF);
    expect(await userError(updateTransfer(ctx.store.id, transfer.id, body, STAFF))).toBe("This transfer is completed, so its items can't be changed");

    const scrapped = await draft([{ variant: tee, quantity: 1 }]);
    await cancelTransfer(ctx.store.id, scrapped.id, { note: null }, STAFF);
    expect(await userError(updateTransfer(ctx.store.id, scrapped.id, body, STAFF))).toBe("This transfer is cancelled, so its items can't be changed");
  });

  it("reopens a pending transfer for editing, moves nothing doing it, and refuses once it has shipped", async () => {
    const tee = await makeVariant("Reopened Tee", { available: 5 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    const before = await level(tee.inventoryItemId, origin().id);

    await submitTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await reopenTransfer(ctx.store.id, transfer.id, STAFF)).toEqual({ status: "DRAFT" });
    // a reopened transfer is editable again, which is the whole point of the event
    await updateTransfer(ctx.store.id, transfer.id, { originLocationId: origin().id, destinationLocationId: shop.id, lines: [{ variantId: tee.id, quantity: 1 }] }, STAFF);
    expect((await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].quantity).toBe(1);

    const actions = (await db.event.findMany({ where: { storeId: ctx.store.id, subjectType: "TRANSFER", subjectId: transfer.id }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
    expect(actions).toEqual(["transfer_created", "transfer_submitted", "transfer_reopened", "transfer_updated"]);
    // freezing and unfreezing the lines is bookkeeping: no stock has moved at any point
    expect(await ledger(transfer.id)).toHaveLength(0);
    expect(await level(tee.inventoryItemId, origin().id)).toEqual(before);

    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await userError(reopenTransfer(ctx.store.id, transfer.id, STAFF))).toBe("This transfer is in transit, so it can't be reopened");
    expect(await userError(reopenTransfer(ctx.store.id, (await draft([{ variant: tee, quantity: 1 }])).id, STAFF))).toBe("This transfer is draft, so it can't be reopened");
  });
});

// ───────────── numbering, the timeline and the picker ─────────────

describe("the document itself", () => {
  it("numbers transfers per store, gaplessly, and names them T1001", async () => {
    const tee = await makeVariant("Numbered Tee", { available: 5 });
    const first = await draft([{ variant: tee, quantity: 1 }]);
    const second = await draft([{ variant: tee, quantity: 1 }]);
    expect(Number(second.name.slice(1))).toBe(Number(first.name.slice(1)) + 1);
    expect(first.name).toMatch(/^T\d{4}$/);
  });

  it("writes one TRANSFER event per mutation, and they reach the activity log", async () => {
    const tee = await makeVariant("Logged Tee", { available: 5 });
    const transfer = await draft([{ variant: tee, quantity: 2 }]);
    await shipTransfer(ctx.store.id, transfer.id, STAFF);

    const events = await db.event.findMany({ where: { storeId: ctx.store.id, subjectType: "TRANSFER", subjectId: transfer.id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["transfer_created", "transfer_shipped"]);
    expect(events[0].message).toBe(`Transfer ${transfer.name} created: 2 items from ${origin().name} to Shop`);
    expect(events[1].message).toBe(`Marked as shipped: 2 items left ${origin().name}`);
    expect(events.every((e) => e.userId === STAFF && e.attributeToUser)).toBe(true);

    // Settings › Store activity log: the subject has to be filterable, gated on products, and link
    // somewhere — subjectPath is compile-guarded, the other two fall back silently
    const log = await listActivity(ctx.store.id, { subjectType: "TRANSFER", page: 1 });
    expect(log.rows.map((r) => r.subjectId)).toContain(transfer.id);
    expect(subjectResource("TRANSFER")).toBe("products");
    expect(subjectPath("TRANSFER", transfer.id, "transfer_shipped")).toBe(`/products/transfers/${transfer.id}`);
  });

  it("lists with tabs, counts and a search over name and reference", async () => {
    const tee = await makeVariant("Listed Tee", { available: 9 });
    const reference = `PO-${Date.now()}`;
    const transfer = await draft([{ variant: tee, quantity: 1 }], { referenceName: reference, note: "handle with care" });

    const byName = await listTransfers(ctx.store.id, { q: transfer.name });
    expect(byName.total).toBe(1);
    expect(byName.rows[0]).toMatchObject({ name: transfer.name, originName: origin().name, destinationName: "Shop", referenceName: reference });
    expect(byName.rows[0].totals).toMatchObject({ quantity: 1, shipped: 0, accounted: 0 });

    expect((await listTransfers(ctx.store.id, { q: reference })).total).toBe(1);
    expect((await listTransfers(ctx.store.id, { status: "draft", q: reference })).counts).toMatchObject({ all: 1, DRAFT: 1 });
    expect((await listTransfers(ctx.store.id, { status: "completed", q: reference })).total).toBe(0);
    // another store's list never sees it
    expect((await listTransfers(other.store.id, { q: transfer.name })).total).toBe(0);
  });

  it("re-reads a draft's availability at whichever origin the form now points at", async () => {
    // the form's draft-time warning rests entirely on this: change the origin and every line's
    // "available" has to become the new location's number, not keep the old one
    const tee = await makeVariant("Rerouted Tee", { available: 6 });
    expect(await transferAvailability(ctx.store.id, origin().id, [tee.id])).toEqual({ [tee.id]: 6 });
    expect(await transferAvailability(ctx.store.id, shop.id, [tee.id])).toEqual({ [tee.id]: 0 });
    // an untracked variant has no stock to report, and an empty draft asks for nothing
    const untracked = await makeVariant("Rerouted Untracked", { tracked: false });
    expect(await transferAvailability(ctx.store.id, origin().id, [untracked.id])).toEqual({});
    expect(await transferAvailability(ctx.store.id, origin().id, [])).toEqual({});
    // and neither another store's variant nor its location leaks a number into this store's form
    const theirs = await makeVariant("Their Rerouted Tee", { available: 9, storeId: other.store.id, locationId: other.location.id });
    expect(await transferAvailability(ctx.store.id, origin().id, [theirs.id])).toEqual({});
    expect(await transferAvailability(ctx.store.id, other.location.id, [tee.id])).toEqual({ [tee.id]: 0 });
  });

  it("offers the picker one location's stock and hides untracked variants", async () => {
    const tee = await makeVariant("Picker Tee", { available: 7 });
    await makeVariant("Picker Untracked", { tracked: false });

    const atOrigin = await searchTransferItems(ctx.store.id, origin().id, "Picker Tee");
    expect(atOrigin[0].variants[0]).toMatchObject({ id: tee.id, available: 7 });
    // the destination holds none of it, and "Available" on this screen means this location
    const atShop = await searchTransferItems(ctx.store.id, shop.id, "Picker Tee");
    expect(atShop[0].variants[0].available).toBe(0);

    expect((await searchTransferItems(ctx.store.id, origin().id, "Picker Untracked")).length).toBe(0);
    expect(await searchTransferItems(ctx.store.id, other.location.id, "Picker Tee")).toEqual([]);
  });
});

// ───────────── what the destination's own screen is told ─────────────

/**
 * `locationTransitSummary` is what Settings › Locations warns a merchant with before they deactivate
 * a location that has stock on the way to it. It is a warning and never a guard: `setLocationActive`
 * stays exactly as permissive as it was, because a transfer must always be receivable or unwindable
 * whatever the destination's setting says (the two tests above prove that for receive and cancel).
 */
describe("what is on its way to a location", () => {
  /** Its own destination, so the counts are the test's and not every earlier shipment's. */
  async function depot(name: string) {
    const created = await saveLocation(ctx.store.id, null, { name, countryCode: "US" });
    return { id: created.id, name: created.name };
  }

  it("counts the units and the transfers they are on, and clears when they arrive", async () => {
    const to = await depot("Transit Depot");
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 0, committedUnits: 0, openTransfers: 0 });

    const tee = await makeVariant("Depot Tee", { available: 9 });
    const transfer = await draft([{ variant: tee, quantity: 6 }], { destinationLocationId: to.id });
    // a drafted transfer is not on its way anywhere yet
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 0, committedUnits: 0, openTransfers: 0 });

    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 6, committedUnits: 0, openTransfers: 1 });

    const lineId = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems[0].id;
    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 4, rejectedQuantity: 0 }] }, STAFF);
    // still open, and the two units nobody has unpacked are still on their way
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 2, committedUnits: 0, openTransfers: 1 });

    await receiveTransferItems(ctx.store.id, transfer.id, { lines: [{ transferLineItemId: lineId, receivedQuantity: 2, rejectedQuantity: 0 }] }, STAFF);
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 0, committedUnits: 0, openTransfers: 0 });
    expect(await level(tee.inventoryItemId, to.id)).toMatchObject({ available: 6, incoming: 0 });
  });

  it("warns and nothing more: the destination still deactivates, and the unwind still lands", async () => {
    const to = await depot("Closing Depot");
    const tee = await makeVariant("Closing Tee", { available: 7 });
    const transfer = await draft([{ variant: tee, quantity: 3 }], { destinationLocationId: to.id });
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 3, committedUnits: 0, openTransfers: 1 });

    // the merchant reads the banner and deactivates anyway — which is their right
    await setLocationActive(ctx.store.id, to.id, false);
    expect((await getLocation(ctx.store.id, to.id))!.isActive).toBe(false);
    // the units are still on their way, and the screen still says so
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 3, committedUnits: 0, openTransfers: 1 });

    expect(await cancelTransfer(ctx.store.id, transfer.id, { note: null }, STAFF)).toEqual({ status: "CANCELLED", returned: 3 });
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 0, committedUnits: 0, openTransfers: 0 });
    expect(await level(tee.inventoryItemId, origin().id)).toMatchObject({ available: 7 });
  });

  /**
   * The one deactivation `setLocationActive` genuinely refuses is the one with committed stock on
   * it, and a destination can easily be receiving a transfer *and* holding an unfulfilled order. So
   * the summary carries that number too: the screen reads it to say "this can't be deactivated at
   * all" (deactivateNote in src/lib/commerce/transfers.ts) instead of promising an outcome the
   * server is about to deny. Still only copy — the server below is untouched.
   */
  it("also counts what is committed here, which is the deactivation the server does refuse", async () => {
    const to = await depot("Committed Depot");
    // its only stock is at the depot, so the order has nowhere else to be routed from
    const tee = await makeVariant("Committed Tee", { available: 5, locationId: to.id });
    const inbound = await makeVariant("Inbound Tee", { available: 4 });
    const transfer = await draft([{ variant: inbound, quantity: 2 }], { destinationLocationId: to.id });
    await shipTransfer(ctx.store.id, transfer.id, STAFF);
    expect(await locationTransitSummary(ctx.store.id, to.id)).toEqual({ incomingUnits: 2, committedUnits: 0, openTransfers: 1 });

    await placeTestOrder([tee]);
    // the unit did not leave the depot, it changed column: available 5 → 4, on-hand still 5
    expect(await level(tee.inventoryItemId, to.id)).toMatchObject({ available: 4, onHand: 5 });
    const summary = await locationTransitSummary(ctx.store.id, to.id);
    expect(summary).toEqual({ incomingUnits: 2, committedUnits: 1, openTransfers: 1 });

    // and that is exactly the number the server refuses on, which is why the copy reads it
    await expect(setLocationActive(ctx.store.id, to.id, false)).rejects.toThrow(/unfulfilled orders/);
    expect((await getLocation(ctx.store.id, to.id))!.isActive).toBe(true);
  });
});

// ───────────── what a receiver is told ─────────────

describe("webhooks", () => {
  it("queues one inventory_levels/update per movement, carrying the transfer's reference", async () => {
    const subscription = await createSubscription(ctx.store.id, { topic: "INVENTORY_LEVELS_UPDATE", uri: "http://127.0.0.1:9/levels", enabled: true });
    try {
      const a = await makeVariant("Hooked A", { available: 5 });
      const b = await makeVariant("Hooked B", { available: 5 });
      const transfer = await draft([
        { variant: a, quantity: 2 },
        { variant: b, quantity: 1 },
      ]);
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });

      await shipTransfer(ctx.store.id, transfer.id, STAFF);
      // two locations × two lines
      let rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, orderBy: { createdAt: "asc" } });
      expect(rows).toHaveLength(4);
      expect(rows.map((r) => topicWire(r.topic))).toEqual(["inventory_levels/update", "inventory_levels/update", "inventory_levels/update", "inventory_levels/update"]);
      const envelopes = rows.map((r) => r.payload as unknown as { data: Record<string, unknown> });
      expect(envelopes.every((e) => e.data.referenceDocumentUri === `transfer:${transfer.id}`)).toBe(true);
      expect(envelopes.some((e) => e.data.locationId === shop.id && e.data.incoming === 2)).toBe(true);

      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
      const lines = (await getTransferDetail(ctx.store.id, transfer.id))!.transfer.lineItems;
      await receiveTransferItems(ctx.store.id, transfer.id, { lines: lines.map((l) => ({ transferLineItemId: l.id, receivedQuantity: l.shippedQuantity, rejectedQuantity: 0 })) }, STAFF);
      rows = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id } });
      // one per line: a receipt is one movement at one location, however many columns it touches
      expect(rows).toHaveLength(2);
      expect((rows[0].payload as unknown as { data: Record<string, unknown> }).data).toMatchObject({ locationId: shop.id, incoming: 0 });
    } finally {
      await deleteSubscription(ctx.store.id, subscription.subscription.id, null);
      const queued = await db.webhookDelivery.findMany({ where: { storeId: ctx.store.id }, select: { jobId: true } });
      await db.webhookDelivery.deleteMany({ where: { storeId: ctx.store.id } });
      await db.job.deleteMany({ where: { id: { in: queued.map((q) => q.jobId).filter((id): id is string => Boolean(id)) } } });
    }
  });
});
