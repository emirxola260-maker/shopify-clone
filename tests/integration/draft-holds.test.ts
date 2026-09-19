import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Draft order stock holds (docs/PLAN.md Appendix D, "Draft order with reserveInventoryUntil"):
 * the second claim path into `InventoryReservation`, beside the checkout one.
 *
 * Its own file rather than a section of `orders.test.ts`: that suite is contested, and everything
 * here is about one column and the three functions that now write it.
 *
 * What it pins, and why each case is here rather than assumed:
 *
 *  - a hold moves `available → reserved` **at the location routing chose**, not at the default one,
 *    so a store whose stock sits away from its default location holds the right units;
 *  - a shopper then meets the ordinary sold-out refusal, which is the whole point of holding;
 *  - completing the draft moves `reserved → committed` and takes `available` down **once**, through
 *    the same consumed map the cart path uses, and leaves no open reservation behind;
 *  - deleting a reserved draft gives the stock back *before* the row goes — the FK cascade would
 *    otherwise drop the reservations with the units still missing from `available`;
 *  - a lapsed hold comes back through the ordinary expiry sweep, referenced as `reservation:<id>`
 *    because a draft reservation has no cart to name;
 *  - and the negative case: a draft with no `reserveInventoryUntil` holds nothing at all, which is
 *    every draft that existed before this was built.
 */

import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { saveProduct } from "@/server/modules/products";
import { addToCart } from "@/server/modules/cart";
import { completeDraftOrder, deleteDraftOrders, draftOrderInputSchema, getDraftOrderForEdit, saveDraftOrder } from "@/server/modules/draft-orders";
import { releaseExpiredReservations } from "@/server/modules/inventory/reservations";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
/** The location that actually holds stock; the store's default one stays empty on purpose. */
let shelf: { id: string };
const storeId = () => ctx.store.id;

beforeAll(async () => {
  ctx = await createTestStore("Draft stock holds");
  shelf = await db.location.create({ data: { storeId: storeId(), name: "Shelf", countryCode: "US" } });
});

afterAll(async () => {
  // orders first: fulfillment orders reference the location with ON DELETE RESTRICT
  await db.order.deleteMany({ where: { storeId: storeId() } });
  await ctx.cleanup();
});

// ───────────── builders ─────────────

const variantInput = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: false,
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

/** A tracked variant whose whole stock sits at `shelf`, never at the default location. */
async function makeVariant(title: string, opts: { available?: number; policy?: "DENY" | "CONTINUE" } = {}) {
  const { id } = await saveProduct(
    storeId(),
    null,
    productInput({ title, variants: [variantInput({ inventoryPolicy: opts.policy ?? "DENY", inventory: [{ locationId: shelf.id, available: opts.available ?? 5 }] })] }),
  );
  await db.product.update({ where: { id }, data: { publishedAt: new Date() } });
  return db.productVariant.findFirstOrThrow({ where: { productId: id } });
}

const address = { firstName: "Ada", lastName: "Lovelace", company: null, address1: "12 Market St", address2: null, city: "Springfield", province: null, provinceCode: "IL", country: null, countryCode: "US", zip: "62701", phone: null };

/** "YYYY-MM-DD", n days from today, as the editor's date control sends it. */
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

type DraftLine = { variantId: string; quantity: number };

function draftInput(lines: DraftLine[], reserveInventoryUntil: string | null = null) {
  return {
    lines: lines.map((l) => ({ custom: false as const, variantId: l.variantId, quantity: l.quantity })),
    email: "ada@example.com",
    shippingAddress: address,
    shipping: { title: "Courier", price: 500 },
    reserveInventoryUntil,
  };
}

const levelAt = (inventoryItemId: string, locationId: string) =>
  db.inventoryLevel.findUnique({ where: { inventoryItemId_locationId: { inventoryItemId, locationId } }, select: { available: true, reserved: true, committed: true } });

const shelfLevel = (inventoryItemId: string) => levelAt(inventoryItemId, shelf.id);

const holdsOf = (draftOrderId: string) =>
  db.inventoryReservation.findMany({ where: { draftOrderId }, orderBy: { createdAt: "asc" }, select: { id: true, cartId: true, locationId: true, quantity: true, expiresAt: true, consumedAt: true, releasedAt: true } });

async function userError(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(UserError);
  return (e as Error).message;
}

// ───────────── the hold ─────────────

describe("reserving a draft order's stock", () => {
  it("holds the units at the location that has them and gives them back when the date is cleared", async () => {
    const v = await makeVariant("Walnut Stool", { available: 3 });
    const until = inDays(7);
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }], until), null);

    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 2, committed: 0 });
    // the store's default location holds none of it, so the hold cannot have landed there
    expect(await levelAt(v.inventoryItemId, ctx.location.id)).toEqual({ available: 0, reserved: 0, committed: 0 });

    const held = await holdsOf(draft.id);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ cartId: null, locationId: shelf.id, quantity: 2, consumedAt: null, releasedAt: null });
    // "until <date>" means through the end of that day
    expect(held[0].expiresAt.toISOString()).toBe(`${until}T23:59:59.999Z`);
    expect((await db.draftOrder.findUniqueOrThrow({ where: { id: draft.id }, select: { reserveInventoryUntil: true } })).reserveInventoryUntil?.toISOString()).toBe(`${until}T23:59:59.999Z`);

    // clearing the date releases the hold
    await saveDraftOrder(storeId(), draft.id, draftInput([{ variantId: v.id, quantity: 2 }], null), null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 3, reserved: 0, committed: 0 });
    expect((await holdsOf(draft.id))[0].releasedAt).not.toBeNull();
    expect((await db.draftOrder.findUniqueOrThrow({ where: { id: draft.id }, select: { reserveInventoryUntil: true } })).reserveInventoryUntil).toBeNull();
  });

  it("moves the hold's expiry when the date changes, without moving stock again", async () => {
    const v = await makeVariant("Ash Bench", { available: 4 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 1 }], inDays(2)), null);
    await saveDraftOrder(storeId(), draft.id, draftInput([{ variantId: v.id, quantity: 1 }], inDays(9)), null);

    const held = await holdsOf(draft.id);
    expect(held).toHaveLength(1);
    expect(held[0].expiresAt.toISOString()).toBe(`${inDays(9)}T23:59:59.999Z`);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 3, reserved: 1, committed: 0 });
  });

  it("gives the editor back the date it is holding to, in the shape the control writes", async () => {
    const v = await makeVariant("Linen Throw", { available: 2 });
    const until = inDays(10);
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 1 }], until), null);
    const edit = await getDraftOrderForEdit(storeId(), draft.id);
    expect(edit?.state.reserveInventoryUntil).toBe(until);
  });

  it("refuses the hold when a DENY line no longer has the stock, and holds nothing at all", async () => {
    const v = await makeVariant("Last Lamp", { available: 1 });
    const message = await userError(saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }], inDays(3)), null));
    expect(message).toMatch(/enough stock/);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 0, committed: 0 });
    expect(await db.inventoryReservation.count({ where: { storeId: storeId(), inventoryItemId: v.inventoryItemId } })).toBe(0);
  });

  it("a shopper can't buy the last unit a draft is holding", async () => {
    const v = await makeVariant("Single Vase", { available: 1 });
    await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 1 }], inDays(5)), null);
    expect(await userError(addToCart(storeId(), null, v.id, 1))).toBe("Single Vase is sold out");
  });
});

// ───────────── completing, deleting, lapsing ─────────────

describe("what happens to a held draft", () => {
  it("completing it turns the hold into committed stock, once, and closes the reservation", async () => {
    const v = await makeVariant("Oak Shelf", { available: 3 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }], inDays(4)), null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 2, committed: 0 });

    const placed = await completeDraftOrder(storeId(), draft.id, { paymentPending: true }, null);

    // available is untouched the second time round: the units come out of `reserved`
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 0, committed: 2 });
    expect(await db.inventoryReservation.count({ where: { draftOrderId: draft.id, consumedAt: null, releasedAt: null } })).toBe(0);
    expect((await holdsOf(draft.id))[0].consumedAt).not.toBeNull();
    const order = await db.order.findUniqueOrThrow({ where: { id: placed.orderId }, select: { draftOrderId: true, fulfillmentOrders: { select: { assignedLocationId: true } } } });
    expect(order.draftOrderId).toBe(draft.id);
    expect(order.fulfillmentOrders.map((fo) => fo.assignedLocationId)).toEqual([shelf.id]);
  });

  /**
   * The hold covers the units it took, and editing the draft deliberately does not move it (that is
   * the v1 carve-out). These two cases are what makes that safe rather than merely cheap: whichever
   * way the lines moved afterwards, completion ends with the right `available` and no stray hold.
   */
  it("a line grown after the hold commits the extra units from available", async () => {
    const v = await makeVariant("Wool Runner", { available: 5 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }], inDays(4)), null);
    await saveDraftOrder(storeId(), draft.id, draftInput([{ variantId: v.id, quantity: 3 }], inDays(4)), null);
    // still the two units the hold took, not three
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 3, reserved: 2, committed: 0 });

    await completeDraftOrder(storeId(), draft.id, { paymentPending: true }, null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 2, reserved: 0, committed: 3 });
  });

  it("a line shrunk after the hold gives the unused units back as the order is placed", async () => {
    const v = await makeVariant("Jute Mat", { available: 5 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }], inDays(4)), null);
    await saveDraftOrder(storeId(), draft.id, draftInput([{ variantId: v.id, quantity: 1 }], inDays(4)), null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 3, reserved: 2, committed: 0 });

    await completeDraftOrder(storeId(), draft.id, { paymentPending: true }, null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 4, reserved: 0, committed: 1 });
  });

  it("deleting a reserved draft gives the stock back", async () => {
    const v = await makeVariant("Cedar Box", { available: 6 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 4 }], inDays(6)), null);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 2, reserved: 4, committed: 0 });

    expect(await deleteDraftOrders(storeId(), [draft.id])).toBe(1);
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 6, reserved: 0, committed: 0 });
    // the rows went with the draft (cascade); what matters is that the stock came back first
    expect(await db.inventoryReservation.count({ where: { draftOrderId: draft.id } })).toBe(0);
  });

  it("the expiry sweep gives a lapsed hold back, referenced by the reservation", async () => {
    const v = await makeVariant("Brass Hook", { available: 5 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 3 }], inDays(1)), null);
    const [held] = await holdsOf(draft.id);
    await db.inventoryReservation.update({ where: { id: held.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

    await db.$transaction((tx) => releaseExpiredReservations(tx));

    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 5, reserved: 0, committed: 0 });
    const ledger = await db.inventoryAdjustment.findMany({ where: { storeId: storeId(), inventoryItemId: v.inventoryItemId, reason: "RESERVATION_DELETED" }, select: { referenceDocumentUri: true } });
    expect(ledger.map((l) => l.referenceDocumentUri)).toContain(`reservation:${held.id}`);
  });
});

// ───────────── the negative case ─────────────

describe("a draft with no reserve-until date", () => {
  it("holds nothing, and completes exactly as it does today", async () => {
    const v = await makeVariant("Plain Mug", { available: 3 });
    const draft = await saveDraftOrder(storeId(), null, draftInput([{ variantId: v.id, quantity: 2 }]), null);

    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 3, reserved: 0, committed: 0 });
    expect(await holdsOf(draft.id)).toEqual([]);
    expect((await db.draftOrder.findUniqueOrThrow({ where: { id: draft.id }, select: { reserveInventoryUntil: true } })).reserveInventoryUntil).toBeNull();

    await completeDraftOrder(storeId(), draft.id, { paymentPending: true }, null);
    // straight from available to committed, the manual path of Appendix D
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 0, committed: 2 });
    expect(await holdsOf(draft.id)).toEqual([]);
  });

  it("never holds a custom line, which has no stock to hold", async () => {
    const v = await makeVariant("Hemp Rope", { available: 2 });
    const draft = await saveDraftOrder(
      storeId(),
      null,
      {
        lines: [
          { custom: false as const, variantId: v.id, quantity: 1 },
          { custom: true as const, title: "Fitting service", price: 3000, quantity: 1, taxable: false, requiresShipping: false },
        ],
        email: "ada@example.com",
        shippingAddress: address,
        reserveInventoryUntil: inDays(8),
      },
      null,
    );

    const held = await holdsOf(draft.id);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ locationId: shelf.id, quantity: 1 });
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 1, reserved: 1, committed: 0 });
  });

  it("stores no date when there is nothing in the draft to reserve", async () => {
    // only custom lines, so `draftAllocations` produces nothing and no hold is ever taken. Storing
    // the date anyway made the editor read "Reserve stock until <date>" over an order holding
    // nothing — a promise the app could not keep and would never get round to keeping.
    const draft = await saveDraftOrder(
      storeId(),
      null,
      {
        lines: [{ custom: true as const, title: "Consultation", price: 4500, quantity: 1, taxable: false, requiresShipping: false }],
        email: "ada@example.com",
        shippingAddress: address,
        reserveInventoryUntil: inDays(9),
      },
      null,
    );

    expect(await holdsOf(draft.id)).toEqual([]);
    expect((await db.draftOrder.findUniqueOrThrow({ where: { id: draft.id }, select: { reserveInventoryUntil: true } })).reserveInventoryUntil).toBeNull();
    // …and the editor it reloads into agrees, rather than offering a date to "clear"
    expect((await getDraftOrderForEdit(storeId(), draft.id))?.state.reserveInventoryUntil).toBeNull();
  });
});

// ───────────── the boundary the whole feature ships across ─────────────

describe("the payload the Server Action hands the service", () => {
  it("holds stock when the date arrives already parsed, which is the only way the admin sends it", async () => {
    /*
     * `saveDraftOrderAction` parses `draftOrderInputSchema` and passes `parsed.data` on;
     * `saveDraftOrder` parses the same schema again over that output. Every case above calls the
     * service with a raw "YYYY-MM-DD" string and so never crosses that boundary — but the merchant
     * only ever crosses it, and a transform that turned a string into a `Date` one way and refused a
     * `Date` on the way back made the feature unreachable from its one writer: a raw ZodError out of
     * a Server Action, no draft saved, and nothing in the suite the wiser.
     */
    const v = await makeVariant("Ash Bench", { available: 4 });
    const until = inDays(6);
    const raw = draftInput([{ variantId: v.id, quantity: 2 }], until);

    const once = draftOrderInputSchema.parse(raw);
    expect(once.reserveInventoryUntil).toEqual(new Date(`${until}T23:59:59.999Z`));
    // the round trip itself, before any database is involved: parsing the output must give the output
    expect(draftOrderInputSchema.parse(once).reserveInventoryUntil).toEqual(once.reserveInventoryUntil);

    const draft = await saveDraftOrder(storeId(), null, once, null);
    const held = await holdsOf(draft.id);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ locationId: shelf.id, quantity: 2, expiresAt: new Date(`${until}T23:59:59.999Z`) });
    expect(await shelfLevel(v.inventoryItemId)).toEqual({ available: 2, reserved: 2, committed: 0 });

    // and saving the parsed payload a second time — the shape a merchant's second Save sends — is
    // still the same hold rather than a second one
    const again = await saveDraftOrder(storeId(), draft.id, draftOrderInputSchema.parse(draftInput([{ variantId: v.id, quantity: 2 }], until)), null);
    expect(again.id).toBe(draft.id);
    expect(await holdsOf(draft.id)).toHaveLength(1);
  });
});
