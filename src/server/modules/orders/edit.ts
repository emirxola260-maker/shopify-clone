import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { formatMoney } from "@/lib/money";
import { enqueue } from "@/server/jobs";
import { lockStockRows, moveInventory } from "@/server/modules/inventory";
import { indexStock, routeLines, type DeliveryMethodType } from "@/lib/commerce/routing";
import { initialFulfillmentOrderStatus } from "@/lib/commerce/order-status";
import { pickTaxAddress, type TaxAddress } from "@/lib/commerce/tax";
import { unitsHeldOnOrder } from "@/lib/commerce/returns";
import { planOrderEdit, removableUnits, type OrderEditPlan, type OrderEditResume, type OrderEditState, type OrderEditVariantState } from "@/lib/commerce/order-edit";
import { orderEditInputSchema, orderEditRequestSchema, type OrderEditRequestInput } from "@/lib/schemas/order-edit";
import { loadDraftTaxContext } from "@/server/modules/draft-orders";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { orderEditPayload } from "@/server/modules/webhooks/payloads";
import { logOrderEvent, lockOrder, TX_OPTIONS } from "./core";
import { createRefund, done, emitOrderUpdated, recomputeOrder, toRefundState } from "./operations";
import { returnStatesOf } from "./returns";

/**
 * Order editing (docs/PLAN.md Appendix Q): items added to an order after it was placed, and
 * unshipped items taken off it, in one merchant save.
 *
 * The money has two independent halves and they are never netted:
 *  - added items are new `LineItem` rows with their own `TaxLine` rows and no discount; they raise
 *    the order's totals, so `totalOutstanding` becomes exactly what the customer now owes and
 *    "Mark as paid" collects that and nothing more;
 *  - removed units go through `createRefund` with `amount: null`, so every guard the refund engine
 *    already has — the maximum refundable, the gateways, gift-card credit, the fulfillment order,
 *    the inventory ledger — keeps working, and no REFUND_DISCREPANCY adjustment is ever written.
 *
 * One postage charge may be added the same way: a custom `ShippingLine` at the price the merchant
 * typed, taxed at the order's own rates, counted inside the added half (`OrderEdit.addedTotal`) so
 * that "Mark as paid" is offered for it and collects it to the cent. Only adding — see
 * `writeShippingAddition`, and `shippingBlockedReason` in the engine for the three orders that
 * refuse it outright rather than getting SHIPPING-class allocations or a pickup order wrong.
 *
 * `OrderEdit.id` is the idempotency key for the whole edit *and* the id of the refund it creates,
 * so re-submitting the same edit returns the first one and changes nothing.
 *
 * Three transactions, in this order: the additions (under the order lock and the same
 * `InventoryLevel` lock `placeOrder` takes), then the refund (its own transaction, guarded against
 * a fulfillment that slipped in since the plan), then a short one that applies the edit and
 * describes it. Only the last one emits `orders/updated` for the edit itself; a card refund that
 * Stripe settles afterwards still emits one of its own, because that is a later change to the order.
 *
 * An attempt that dies between those transactions is resumed, not restarted: the same edit id finds
 * the half that was written (the added lines, or the refund) and only redoes what is missing. The
 * edit screen keeps its id for exactly that reason, on a refusal as well as on a lost response.
 */

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

const OPEN_FO_STATUS = ["OPEN", "IN_PROGRESS", "SCHEDULED", "INCOMPLETE"] as const;

/** Every row an edit reads, priced and validated. */
const EDIT_INCLUDE = {
  lineItems: {
    orderBy: { createdAt: "asc" },
    include: {
      taxLines: true,
      discountAllocations: { include: { discountApplication: true } },
      fulfillmentOrderLineItems: { include: { fulfillmentOrder: true } },
      variant: { include: { inventoryItem: true } },
    },
  },
  // oldest first: `deliveryPlan` and `taxAddressOf` below both read shippingLines[0] and mean "the
  // line the order was placed with", which a postage charge an edit added must never displace.
  // ShippingLine ids are uuid(7), so id order is creation order.
  shippingLines: { orderBy: { id: "asc" }, include: { taxLines: true, refundShippingLines: true, pickupLocation: { select: { id: true, countryCode: true, provinceCode: true } } } },
  // only their class: a SHIPPING-class one refuses a postage charge rather than being re-evaluated
  discountApplications: { select: { discountClass: true } },
  transactions: true,
  returns: { include: { lineItems: true } },
  // oldest first, so the fulfillment order an added line joins is the same one in the preview and
  // in the save; without an order the database may hand them back either way round
  fulfillmentOrders: { orderBy: { createdAt: "asc" }, include: { holds: { where: { releasedAt: null } } } },
  shippingAddress: { select: { countryCode: true, provinceCode: true } },
  billingAddress: { select: { countryCode: true, provinceCode: true } },
} satisfies Prisma.OrderInclude;

type EditOrder = Prisma.OrderGetPayload<{ include: typeof EDIT_INCLUDE }>;

async function loadOrder(client: Client, storeId: string, orderId: string): Promise<EditOrder> {
  const order = await client.order.findFirst({ where: { id: orderId, storeId }, include: EDIT_INCLUDE });
  if (!order) throw new UserError("Order not found");
  return order;
}

/** A catalogue variant with everything an added line needs. */
const VARIANT_INCLUDE = {
  product: {
    select: {
      id: true,
      title: true,
      vendor: true,
      status: true,
      isGiftCard: true,
      media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } },
      collections: { select: { collectionId: true } },
    },
  },
  inventoryItem: { select: { id: true, tracked: true, requiresShipping: true, weightGrams: true, inventoryLevels: { select: { locationId: true, available: true } } } },
  media: { select: { mediaFile: { select: { url: true } } } },
} satisfies Prisma.ProductVariantInclude;

type EditVariant = Prisma.ProductVariantGetPayload<{ include: typeof VARIANT_INCLUDE }>;

const variantName = (v: EditVariant) => (v.title && v.title !== "Default Title" ? `${v.product.title} - ${v.title}` : v.product.title);

/** Units of a line still sitting on a fulfillment order that has not been closed or cancelled. */
function openRemainingOf(li: EditOrder["lineItems"][number]) {
  return li.fulfillmentOrderLineItems
    .filter((f) => f.fulfillmentOrder.status !== "CLOSED" && f.fulfillmentOrder.status !== "CANCELLED")
    .reduce((s, f) => s + f.remainingQuantity, 0);
}

/**
 * Where an added line joins the order. A pickup order's line joins a PICK_UP fulfillment order at
 * the order's pickup location and a shipping order's line a SHIPPING one; a line that needs no
 * shipping forms its own NONE group, exactly as `placeOrder` arranges them. An open fulfillment
 * order of the right kind is reused (a held one is not: new items must not disappear behind a hold
 * the merchant put on something else), otherwise one is created.
 */
function deliveryPlan(order: EditOrder) {
  const shippingLine = order.shippingLines[0] ?? null;
  const pickupLocationId = shippingLine?.deliveryMethodType === "PICK_UP" ? shippingLine.pickupLocationId : null;
  const shippableKind: DeliveryMethodType = pickupLocationId ? "PICK_UP" : "SHIPPING";
  const open = order.fulfillmentOrders.filter((fo) => (OPEN_FO_STATUS as readonly string[]).includes(fo.status) && fo.holds.length === 0);
  const reuseFor = (kind: DeliveryMethodType) => open.find((fo) => fo.deliveryMethodType === kind && (kind !== "PICK_UP" || !pickupLocationId || fo.assignedLocationId === pickupLocationId)) ?? null;
  return {
    pickupLocationId,
    kindFor: (requiresShipping: boolean): DeliveryMethodType => (requiresShipping ? shippableKind : "NONE"),
    reuseFor,
    /** where a line of this kind would be committed, when that is already decided */
    locationFor: (kind: DeliveryMethodType) => reuseFor(kind)?.assignedLocationId ?? (kind === "PICK_UP" ? pickupLocationId : null),
    destinationId: order.shippingAddressId,
    deliveryMethodName: shippingLine?.title ?? null,
  };
}

/** The tax destination this order was priced at (Appendix H: pickup ?? shipping ?? billing ?? store). */
function taxAddressOf(order: EditOrder, storeAddress: TaxAddress | null): TaxAddress | null {
  const shippingLine = order.shippingLines[0] ?? null;
  const pickup = shippingLine?.pickupLocation ?? null;
  return pickTaxAddress({
    isPickup: shippingLine?.deliveryMethodType === "PICK_UP",
    pickupAddress: pickup?.countryCode ? { countryCode: pickup.countryCode, provinceCode: pickup.provinceCode } : null,
    shippingAddress: order.shippingAddress?.countryCode ? { countryCode: order.shippingAddress.countryCode, provinceCode: order.shippingAddress.provinceCode } : null,
    billingAddress: order.billingAddress?.countryCode ? { countryCode: order.billingAddress.countryCode, provinceCode: order.billingAddress.provinceCode } : null,
    storeAddress,
  });
}

/** Everything `planOrderEdit` needs, read inside whatever transaction the caller holds. */
async function editState(client: Client, storeId: string, order: EditOrder, variantIds: string[]): Promise<{ state: OrderEditState; variants: Map<string, EditVariant> }> {
  const [tax, variantRows, discrepancy] = await Promise.all([
    loadDraftTaxContext(client, storeId),
    variantIds.length ? client.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, include: VARIANT_INCLUDE }) : Promise.resolve([] as EditVariant[]),
    // money an earlier refund sent back for no item: recomputeOrder subtracts it from what is owed,
    // so the balance this plan reports has to subtract it too
    client.orderAdjustment.aggregate({ where: { refund: { orderId: order.id }, kind: "REFUND_DISCREPANCY" }, _sum: { amount: true } }),
  ]);
  const returns = returnStatesOf(order.returns);
  const delivery = deliveryPlan(order);
  const variants = new Map(variantRows.filter((v) => v.product.status !== "ARCHIVED").map((v) => [v.id, v]));

  const variantStates: OrderEditVariantState[] = [...variants.values()].map((v) => {
    // Where this line can be committed decides how much of it is available. A pickup or
    // non-shippable line is pinned to one location and only that location's stock counts. A
    // shippable one may join the order's open fulfillment order or, when that location is short, be
    // routed to a location that is not — and an addition is never split over two locations, because
    // `writeAdditions` below opts out of routing's splitting (`splitLines: false`), so the honest
    // figure is the most any one location holds. The authoritative gate runs under the stock lock in
    // `writeAdditions`, against the location the units actually leave.
    const kind = delivery.kindFor(v.inventoryItem.requiresShipping);
    const pinnedTo = kind === "SHIPPING" ? null : delivery.locationFor(kind);
    const levels = pinnedTo ? v.inventoryItem.inventoryLevels.filter((l) => l.locationId === pinnedTo) : v.inventoryItem.inventoryLevels;
    const available = pinnedTo ? levels.reduce((s, l) => s + l.available, 0) : levels.reduce((best, l) => Math.max(best, l.available), 0);
    return {
      id: v.id,
      name: variantName(v),
      price: v.price,
      taxable: v.taxable,
      isGiftCard: v.product.isGiftCard,
      collectionIds: v.product.collections.map((c) => c.collectionId),
      requiresShipping: v.inventoryItem.requiresShipping,
      weightGrams: v.inventoryItem.weightGrams,
      tracked: v.inventoryItem.tracked,
      inventoryPolicy: v.inventoryPolicy,
      available: v.inventoryItem.tracked ? available : null,
    };
  });

  return {
    variants,
    state: {
      cancelled: Boolean(order.cancelledAt),
      archived: Boolean(order.archivedAt),
      taxesIncluded: order.taxesIncluded,
      taxExempt: order.taxExempt,
      // the store's setting, not the order's: there is no per-order column for it, and it is the
      // same one that decided whether the order's own postage carried tax
      taxShipping: tax.taxShipping,
      shippingLineCount: order.shippingLines.length,
      isPickupOrder: order.shippingLines.some((s) => s.deliveryMethodType === "PICK_UP"),
      hasShippingDiscount: order.discountApplications.some((a) => a.discountClass === "SHIPPING"),
      marketPriceAdjustmentBps: order.marketPriceAdjustmentBps,
      taxAddress: taxAddressOf(order, tax.storeAddress),
      rates: tax.rates,
      overrides: tax.overrides,
      lines: order.lineItems.map((li) => ({
        id: li.id,
        name: li.name,
        currentQuantity: li.currentQuantity,
        openRemaining: openRemainingOf(li),
        heldByReturns: returns.reduce((s, r) => s + unitsHeldOnOrder(r, li.id), 0),
      })),
      variants: variantStates,
      refundState: toRefundState(order),
      totalPrice: order.totalPrice,
      currentTotalPrice: order.currentTotalPrice,
      netPayment: order.netPayment,
      refundDiscrepancy: discrepancy._sum.amount ?? 0,
    },
  };
}

// ───────────────────────── resuming a half-saved edit ─────────────────────────

/**
 * An edit is three transactions and one id. When the refund half is refused the added items are
 * already on the order, and the screen deliberately keeps the submission id and the whole draft so
 * that saving again finishes *this* edit instead of adding the items twice.
 *
 * Everything below is what the preview and the service have to agree about for that to be honest:
 * which half is already written, and that the draft cannot grow a new item in the meantime.
 */

/** Units already on the order under this edit, by variant. */
const addedByVariant = (rows: readonly { variantId: string | null; quantity: number }[]) => {
  const byVariant = new Map<string, number>();
  for (const r of rows) if (r.variantId) byVariant.set(r.variantId, (byVariant.get(r.variantId) ?? 0) + r.quantity);
  return byVariant;
};

/**
 * Additions the request asks for that this edit has not already written. On a resume they can never
 * be saved — the added half is closed — so they are named rather than silently dropped.
 */
function unwrittenAdditions(additions: readonly { variantId: string; quantity: number }[], written: Map<string, number>) {
  const wanted = new Map<string, number>();
  for (const a of additions) wanted.set(a.variantId, (wanted.get(a.variantId) ?? 0) + a.quantity);
  return [...wanted].filter(([variantId, quantity]) => quantity > (written.get(variantId) ?? 0)).map(([variantId]) => variantId);
}

async function variantNames(client: Client, storeId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await client.productVariant.findMany({ where: { storeId, id: { in: [...ids] } }, select: { id: true, title: true, product: { select: { title: true } } } });
  const byId = new Map(rows.map((v) => [v.id, v.title && v.title !== "Default Title" ? `${v.product.title} - ${v.title}` : v.product.title]));
  return ids.map((id) => byId.get(id) ?? "That item");
}

const lockedAdditionsMessage = (names: readonly string[]) =>
  `Part of this edit is already saved, so ${names.join(", ")} can't be added to it. Take ${names.length === 1 ? "it" : "them"} out of this edit and save to finish it, then add ${names.length === 1 ? "it" : "them"} in a new edit.`;

/**
 * A resume never writes the added half again, and a shipping charge leaves no marker on the order
 * saying which edit put it there — so a request that still carries one is named rather than
 * silently dropped, exactly as an item the merchant picked after the refusal is.
 */
const LOCKED_SHIPPING_MESSAGE = "Part of this edit is already saved, so a shipping charge can't be added to it. Take it out of this edit and save to finish it, then add it in a new edit.";

type ResumeAnchor = OrderEditResume & { byVariant: Map<string, number> };

/**
 * What an unapplied `OrderEdit` with this id has already written, or null when the id is free (a
 * first submission, or a refusal that came before anything was written). An *applied* edit is not a
 * resume: `editOrder` replays it, and the screen has already navigated away.
 */
async function resumeAnchor(client: Client, storeId: string, orderId: string, editId: string): Promise<ResumeAnchor | null> {
  const existing = await client.orderEdit.findUnique({ where: { id: editId } });
  if (!existing || existing.orderId !== orderId || existing.storeId !== storeId || existing.appliedAt) return null;
  const [rows, refund] = await Promise.all([
    client.lineItem.findMany({
      where: { orderId, orderEditId: editId },
      select: { name: true, variantId: true, quantity: true, originalUnitPrice: true, discountedTotal: true, taxLines: { select: { price: true } } },
      orderBy: { createdAt: "asc" },
    }),
    client.refund.findFirst({ where: { id: editId, orderId, storeId }, select: { id: true } }),
  ]);
  const additions = rows.map((r) => {
    const tax = r.taxLines.reduce((total, t) => total + t.price, 0);
    return {
      variantId: r.variantId ?? "",
      name: r.name,
      quantity: r.quantity,
      unitPrice: r.originalUnitPrice,
      subtotal: r.discountedTotal,
      taxLines: [],
      tax,
      total: r.discountedTotal + tax,
      requiresShipping: false,
      weightGrams: 0,
      taxable: tax > 0,
      isGiftCard: false,
      tracked: false,
    };
  });
  return {
    additions,
    added: { subtotal: existing.addedSubtotal, tax: existing.addedTax, total: existing.addedTotal },
    refunded: Boolean(refund),
    byVariant: addedByVariant(rows),
  };
}

/** An edit the order is carrying that no save ever finished, as the order page describes it. */
export type UnfinishedOrderEdit = {
  id: string;
  startedAt: Date;
  /** the units its first transaction put on the order that are *still* on it */
  additions: { name: string; quantity: number }[];
  /** what those units add to what the customer owes, now */
  addedTotal: number;
  /** a later edit or refund has taken some or all of what it added back off */
  additionsRemovedSince: boolean;
  /** the removal half committed too, so finishing only records the edit */
  refunded: boolean;
};

/**
 * The edit this order was left in the middle of, if there is one.
 *
 * `editOrder` creates the `OrderEdit` row in its first transaction and only stamps `appliedAt` in
 * its third, so an unapplied row *is* an attempt that died between them: its added items are on the
 * order and inside every total, while the units it was going to take off are still there. Nothing
 * else writes such a row and nothing but a finished save clears it.
 *
 * The id was the only thing keeping that edit resumable and it lived in the edit screen's memory,
 * so it died with the tab. Handing it back is what stops the merchant starting a second edit that
 * adds the same items a second time.
 *
 * Newest first: only one edit can be resumed at a time, and the newest is the one whose draft the
 * merchant still remembers.
 */
export async function findUnfinishedEdit(storeId: string, orderId: string): Promise<UnfinishedOrderEdit | null> {
  const row = await db.orderEdit.findFirst({ where: { storeId, orderId, appliedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true } });
  if (!row) return null;
  // the same anchor the preview and the save read, so the three never disagree about which half is written
  const anchor = await resumeAnchor(db, storeId, orderId, row.id);
  if (!anchor) return null;

  // What the banner claims has to be true *now*, and an unapplied edit can be outlived by a later
  // one: nothing stops a second edit removing and refunding the line the first one added, and the
  // edit screen's notice about it is advice, not a lock. The anchor reads `quantity` — what the
  // first transaction wrote — because the preview and the save want exactly that; the banner wants
  // what is still on the order, which is `currentQuantity`, and the money still owed for it.
  const lines = await db.lineItem.findMany({
    where: { orderId, orderEditId: row.id },
    select: { name: true, quantity: true, currentQuantity: true, discountedTotal: true, taxLines: { select: { price: true } } },
    orderBy: { createdAt: "asc" },
  });
  const additionsRemovedSince = lines.some((l) => l.currentQuantity < l.quantity);
  const additions = lines.filter((l) => l.currentQuantity > 0).map((l) => ({ name: l.name, quantity: l.currentQuantity }));
  // Intact, the frozen column is the number the edit itself wrote and the one to print. Once units
  // have gone, it is an overstatement, so what is left is measured off the rows a unit at a time.
  const addedTotal = additionsRemovedSince
    ? sum(lines.map((l) => (l.quantity > 0 ? Math.round(((l.discountedTotal + sum(l.taxLines.map((t) => t.price))) * l.currentQuantity) / l.quantity) : 0)))
    : anchor.added.total;

  return { id: row.id, startedAt: row.createdAt, additions, addedTotal, additionsRemovedSince, refunded: anchor.refunded };
}

// ───────────────────────── reading ─────────────────────────

/**
 * The plan for a request, for the edit screen's summary. Nothing is written.
 *
 * `editId` is the submission id the screen is holding, if any. Without it a resumed edit would be
 * re-planned in full against an order that already carries its added items, and the card and the
 * confirmation dialog would name a total higher than the one a save writes — the opposite of this
 * area's contract, that the number on screen is the number that is written.
 */
export async function previewOrderEdit(storeId: string, orderId: string, raw: unknown, editId?: string | null): Promise<OrderEditPlan> {
  const request = orderEditRequestSchema.parse(raw);
  const order = await loadOrder(db, storeId, orderId);
  const resume = editId ? await resumeAnchor(db, storeId, orderId, editId) : null;
  // the same narrowing `editOrder` does: a resumed edit owes only the half its first attempt missed
  const planned: OrderEditRequestInput = resume ? { additions: [], removals: resume.refunded ? [] : request.removals, shippingAdditions: [] } : request;
  const { state } = await editState(db, storeId, order, planned.additions.map((a) => a.variantId));
  const plan = planOrderEdit(state, planned);
  if (!resume) return plan;
  const locked = await variantNames(db, storeId, unwrittenAdditions(request.additions, resume.byVariant));
  const errors = [
    ...plan.errors,
    ...(locked.length ? [{ code: "RESUME_ADDITIONS_LOCKED" as const, message: lockedAdditionsMessage(locked) }] : []),
    ...(request.shippingAdditions.length ? [{ code: "RESUME_ADDITIONS_LOCKED" as const, message: LOCKED_SHIPPING_MESSAGE }] : []),
  ];
  return { ...plan, errors, resuming: { additions: resume.additions, added: resume.added, refunded: resume.refunded } };
}

/** One order line as the edit screen sees it: how many units may come off, and where they go back. */
export type OrderEditLine = {
  id: string;
  name: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  variantId: string | null;
  productId: string | null;
  /** units still on the order */
  quantity: number;
  fulfilledQuantity: number;
  /** units this edit may take off (unshipped, still on a fulfillment order, not held by a return) */
  removable: number;
  /** price per unit after the discounts it was given at checkout */
  unitPrice: number;
  /** a tracked inventory item, so a removed unit goes back into stock */
  tracked: boolean;
  /** the fulfillment order's location, where removed units go back */
  locationId: string | null;
  /** an earlier edit added this line */
  addedByEdit: boolean;
};

/** Everything the edit screen shows before anything is chosen. Plain data, storeId-scoped. */
export async function getOrderEditState(storeId: string, orderId: string) {
  const order = await loadOrder(db, storeId, orderId);
  const { state } = await editState(db, storeId, order, []);
  const removable = new Map(state.lines.map((l) => [l.id, removableUnits(l)]));
  const lines: OrderEditLine[] = order.lineItems.map((li) => {
    const fos = li.fulfillmentOrderLineItems.map((f) => f.fulfillmentOrder);
    const fo = fos.find((f) => f.status !== "CLOSED" && f.status !== "CANCELLED") ?? fos[0] ?? null;
    return {
      id: li.id,
      name: li.name,
      title: li.title,
      variantTitle: li.variantTitle,
      sku: li.sku,
      imageUrl: li.imageUrl,
      variantId: li.variantId,
      productId: li.productId,
      quantity: li.currentQuantity,
      fulfilledQuantity: li.fulfilledQuantity,
      removable: removable.get(li.id) ?? 0,
      unitPrice: li.quantity > 0 ? Math.round(li.discountedTotal / li.quantity) : li.originalUnitPrice,
      tracked: Boolean(li.variant?.inventoryItem.tracked),
      locationId: fo?.assignedLocationId ?? null,
      addedByEdit: Boolean(li.orderEditId),
    };
  });
  return {
    orderId: order.id,
    orderName: order.name,
    currencyCode: order.currencyCode,
    financialStatus: order.financialStatus,
    email: order.email,
    taxesIncluded: order.taxesIncluded,
    taxExempt: order.taxExempt,
    cancelled: Boolean(order.cancelledAt),
    archived: Boolean(order.archivedAt),
    marketPriceAdjustmentBps: order.marketPriceAdjustmentBps,
    totalPrice: order.totalPrice,
    currentTotalPrice: order.currentTotalPrice,
    totalOutstanding: order.totalOutstanding,
    totalReceived: order.totalReceived,
    totalRefunded: order.totalRefunded,
    updatedAt: order.updatedAt,
    lines,
  };
}
export type OrderEditStateView = Awaited<ReturnType<typeof getOrderEditState>>;

// ───────────────────────── writing ─────────────────────────

type Placed = {
  addition: OrderEditPlan["additions"][number];
  variant: EditVariant;
  kind: DeliveryMethodType;
  fulfillmentOrderId: string | null;
  locationId: string | null;
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Write the added lines: their tax lines, the fulfillment order they join and the stock they
 * commit. Runs inside the edit's first transaction, which already holds the order's row lock.
 */
async function writeAdditions(tx: Tx, storeId: string, order: EditOrder, plan: OrderEditPlan, variants: Map<string, EditVariant>, editId: string, userId: string | null) {
  const delivery = deliveryPlan(order);
  const placed: Placed[] = plan.additions.map((addition) => {
    const variant = variants.get(addition.variantId)!;
    return { addition, variant, kind: delivery.kindFor(variant.inventoryItem.requiresShipping), fulfillmentOrderId: null, locationId: null };
  });

  // Lock this order's stock rows in a stable order through the one helper every stock mover takes
  // (src/server/modules/inventory), so an edit and a checkout for the last unit serialize here and
  // the two can never deadlock against each other.
  const lockItemIds = await lockStockRows(
    tx,
    storeId,
    placed.filter((p) => p.variant.inventoryItem.tracked).map((p) => p.variant.inventoryItemId),
  );

  const [locations, levels] = await Promise.all([
    tx.location.findMany({ where: { storeId }, select: { id: true, name: true, isActive: true, fulfillsOnlineOrders: true, fulfillmentPriority: true, isDefault: true } }),
    lockItemIds.length ? tx.inventoryLevel.findMany({ where: { storeId, inventoryItemId: { in: lockItemIds } }, select: { inventoryItemId: true, locationId: true, available: true } }) : Promise.resolve([]),
  ]);
  if (!locations.length) throw new Error(`Store ${storeId} has no locations`);
  const stock = indexStock(levels);
  // units this edit has already claimed, so two added lines of one item never count the same stock
  const claimed = new Map<string, number>();
  const availableAt = (inventoryItemId: string, locationId: string) => (stock[inventoryItemId]?.[locationId] ?? 0) - (claimed.get(`${inventoryItemId}:${locationId}`) ?? 0);
  const claim = (inventoryItemId: string, locationId: string, quantity: number) => {
    const key = `${inventoryItemId}:${locationId}`;
    claimed.set(key, (claimed.get(key) ?? 0) + quantity);
  };
  // the locations routeLines would consider, so "somewhere else has it" means somewhere routing can reach
  const routable = locations.filter((l) => l.isActive && l.fulfillsOnlineOrders);

  // Where each added line goes, and the stock gate again — here, under the lock and against the
  // location the units will actually leave, because the plan the merchant saw was made before any
  // of these rows were locked.
  for (const p of placed) {
    const fo = delivery.reuseFor(p.kind);
    if (!fo?.assignedLocationId) continue;
    const tracked = p.variant.inventoryItem.tracked;
    const here = tracked ? availableAt(p.variant.inventoryItemId, fo.assignedLocationId) : p.addition.quantity;
    // Joining the order's open fulfillment order is a preference, not a rule. When its location is
    // short and a location routing can reach is not, the line is routed there instead and gets a
    // fulfillment order of its own — otherwise a DENY item in stock at the other warehouse would be
    // refused outright and a CONTINUE one would go negative where the stock never was. A line no
    // location can supply still joins the open one rather than opening a shipment for nothing; a
    // pickup or non-shippable line has no choice of location at all.
    const routeElsewhere = p.kind === "SHIPPING" && here < p.addition.quantity && routable.some((l) => l.id !== fo.assignedLocationId && availableAt(p.variant.inventoryItemId, l.id) >= p.addition.quantity);
    if (routeElsewhere) continue;
    if (tracked && p.variant.inventoryPolicy === "DENY" && p.addition.quantity > here) {
      throw new UserError(here > 0 ? `Only ${here} of ${p.addition.name} available` : `${p.addition.name} is out of stock`);
    }
    p.fulfillmentOrderId = fo.id;
    p.locationId = fo.assignedLocationId;
    if (tracked) claim(p.variant.inventoryItemId, fo.assignedLocationId, p.addition.quantity);
  }

  // a line with no open fulfillment order to join — or one whose location can't supply it — is
  // routed the way placeOrder routes a new order's lines, over what this edit has not already claimed
  const unplaced = placed.filter((p) => !p.locationId);
  if (unplaced.length) {
    const left = levels.map((l) => ({ ...l, available: l.available - (claimed.get(`${l.inventoryItemId}:${l.locationId}`) ?? 0) }));
    const groups = routeLines({
      lines: unplaced.map((p, index) => ({
        key: String(index),
        inventoryItemId: p.variant.inventoryItem.tracked ? p.variant.inventoryItemId : null,
        quantity: p.addition.quantity,
        tracked: p.variant.inventoryItem.tracked,
        inventoryPolicy: p.variant.inventoryPolicy,
        requiresShipping: p.variant.inventoryItem.requiresShipping,
      })),
      locations,
      stock: indexStock(left),
      pickupLocationId: delivery.pickupLocationId,
      // An addition is written as one line item in one fulfillment order (`Placed` carries a single
      // fulfillmentOrderId, and the loop below moves its stock at a single location), so an added line
      // that only two locations could cover together is refused here rather than silently becoming two
      // shipments the merchant never agreed to. Splitting an addition is its own piece of work: the edit
      // plan the merchant approves would have to say so before the write does it.
      splitLines: false,
    });
    for (const group of groups) {
      const short = group.lines.find((l) => l.insufficientStock && l.inventoryPolicy === "DENY");
      if (short) throw new UserError(`${unplaced[Number(short.key)].addition.name} isn't available in that quantity`);
      for (const l of group.lines) {
        const p = unplaced[Number(l.key)];
        p.locationId = group.locationId;
        p.kind = group.deliveryType;
      }
    }
  }

  // one fulfillment order per (kind, location) that has none to reuse. The reused ones are indexed
  // first, so a routed line that lands on the same location joins them instead of opening a second.
  const foFor = new Map<string, string>();
  for (const p of placed) if (p.fulfillmentOrderId) foFor.set(`${p.kind}:${p.locationId}`, p.fulfillmentOrderId);
  for (const p of placed) {
    if (p.fulfillmentOrderId) continue;
    const key = `${p.kind}:${p.locationId}`;
    if (foFor.has(key)) continue;
    const created = await tx.fulfillmentOrder.create({
      data: {
        storeId,
        orderId: order.id,
        status: initialFulfillmentOrderStatus({ onHold: false }),
        assignedLocationId: p.locationId!,
        destinationId: p.kind === "SHIPPING" ? order.shippingAddressId : null,
        deliveryMethodType: p.kind,
        deliveryMethodName: p.kind === "NONE" ? null : delivery.deliveryMethodName,
      },
    });
    foFor.set(key, created.id);
  }

  const groupId = randomUUID();
  for (const p of placed) {
    const v = p.variant;
    const quantity = p.addition.quantity;
    const row = await tx.lineItem.create({
      data: {
        storeId,
        orderId: order.id,
        variantId: v.id,
        productId: v.productId,
        title: v.product.title,
        variantTitle: v.title === "Default Title" ? null : v.title,
        name: p.addition.name,
        sku: v.sku,
        vendor: v.product.vendor,
        imageUrl: v.media?.mediaFile.url ?? v.product.media[0]?.mediaFile.url ?? null,
        quantity,
        currentQuantity: quantity,
        originalUnitPrice: p.addition.unitPrice,
        originalTotal: p.addition.subtotal,
        // added units get no discount: DiscountAllocation rows are the refund engine's proration
        // basis, and re-running the discounts would re-price units that have already been refunded
        totalDiscount: 0,
        discountedTotal: p.addition.subtotal,
        taxable: v.taxable,
        requiresShipping: v.inventoryItem.requiresShipping,
        weightGrams: v.inventoryItem.weightGrams,
        isGiftCard: v.product.isGiftCard,
        customAttributes: [],
        orderEditId: editId,
      },
    });
    for (const t of p.addition.taxLines) {
      if (t.price === 0 && t.ratePpm === 0) continue;
      // orderId is required and is also what the order page's payment card sums: a tax line that
      // carried only its line item would be charged but never shown
      await tx.taxLine.create({ data: { storeId, orderId: order.id, lineItemId: row.id, title: t.title, ratePpm: t.ratePpm, price: t.price, taxRateId: t.taxRateId } });
    }
    const fulfillmentOrderId = p.fulfillmentOrderId ?? foFor.get(`${p.kind}:${p.locationId}`)!;
    await tx.fulfillmentOrderLineItem.create({
      data: { storeId, fulfillmentOrderId, lineItemId: row.id, inventoryItemId: v.inventoryItem.tracked ? v.inventoryItemId : null, totalQuantity: quantity, remainingQuantity: quantity },
    });
    if (v.inventoryItem.tracked) {
      await moveInventory(tx, {
        storeId,
        inventoryItemId: v.inventoryItemId,
        locationId: p.locationId!,
        changes: { available: -quantity, committed: quantity },
        reason: "ORDER_PLACED",
        referenceDocumentUri: `order:${order.id}`,
        userId,
        groupId,
      });
    }
  }

  // Additions raise the as-placed totals as well as the current ones: those columns become
  // "everything ever ordered" rather than "the cart at checkout", which is what the order page's
  // payment card prints. Removals keep lowering only the current ones, through the refund.
  await tx.order.update({
    where: { id: order.id },
    data: {
      totalLineItemsPrice: { increment: plan.added.subtotal },
      subtotalPrice: { increment: plan.added.subtotal },
      totalTax: { increment: plan.added.tax },
      totalPrice: { increment: plan.added.total },
      totalWeightGrams: { increment: sum(placed.map((p) => p.variant.inventoryItem.weightGrams * p.addition.quantity)) },
      currentSubtotalPrice: { increment: plan.added.subtotal },
      currentTotalTax: { increment: plan.added.tax },
      currentTotalPrice: { increment: plan.added.total },
      ...(placed.some((p) => p.variant.inventoryItem.requiresShipping) ? { requiresShipping: true } : {}),
    },
  });
}

/**
 * Write the one postage charge an edit may add: a custom `ShippingLine` at the price the merchant
 * typed, its own tax rows, and the order's shipping columns.
 *
 * All three prices are that one price. `currentDiscountedPrice` is what `suggestRefund` offers back
 * and what `RefundShippingLine` rows accumulate against, `discountedPrice` is what analytics sum,
 * and `originalPrice` is the figure the order page's payment card prints — so a line whose three
 * disagreed would corrupt refunds, reporting and the screen at once. Nothing discounts it: the
 * engine refuses an order that carries a SHIPPING-class discount rather than re-evaluating one.
 *
 * The order's columns move the way Appendix Q moves them for an addition — the as-placed twins as
 * well as the `current*` ones — which is what keeps `totalPrice = subtotalPrice + totalShippingPrice
 * + totalTax` true, and the payment card's rows summing to the total it prints.
 */
async function writeShippingAddition(tx: Tx, storeId: string, order: EditOrder, addition: OrderEditPlan["shippingAdditions"][number]) {
  const row = await tx.shippingLine.create({
    data: {
      storeId,
      orderId: order.id,
      title: addition.title,
      code: null,
      source: "platform",
      // it is not a rate this store offers: no handle, and never re-rated against Appendix G
      custom: true,
      shippingRateHandle: null,
      deliveryMethodType: "SHIPPING",
      pickupLocationId: null,
      originalPrice: addition.price,
      discountedPrice: addition.price,
      currentDiscountedPrice: addition.price,
    },
  });
  for (const t of addition.taxLines) {
    if (t.price === 0 && t.ratePpm === 0) continue;
    // orderId as well as shippingLineId, the same rule an added item's tax line follows: orderId is
    // required, and it is what the payment card and the analytics SQL sum
    await tx.taxLine.create({ data: { storeId, orderId: order.id, shippingLineId: row.id, title: t.title, ratePpm: t.ratePpm, price: t.price, taxRateId: t.taxRateId } });
  }
  await tx.order.update({
    where: { id: order.id },
    data: {
      totalShippingPrice: { increment: addition.price },
      currentShippingPrice: { increment: addition.price },
      totalTax: { increment: addition.tax },
      currentTotalTax: { increment: addition.tax },
      totalPrice: { increment: addition.total },
      currentTotalPrice: { increment: addition.total },
    },
  });
}

export type OrderEditResult = {
  orderEditId: string;
  refundId: string | null;
  added: { subtotal: number; tax: number; total: number };
  removed: { subtotal: number; tax: number; total: number };
  /** what the customer owes for the added items (never reduced by the refund) */
  amountDue: number;
  /** what actually went back on the original payments (never reduced by what was added) */
  amountRefunded: number;
};

/**
 * "Order edited: added 1 × Blue Tee ($25.00 owed); removed 1 × Cap ($15.00 refunded)".
 *
 * Built from the rows the edit wrote, not from the plan this attempt made: an edit that resumes
 * only re-plans the half that is still missing, and the timeline has to describe the whole thing.
 *
 * `shippingLabel` is the postage half of what was added, when there was one. The money is not split
 * out for it: `result.added.total` is everything this edit added and both belong to that one figure.
 */
function editMessage(
  added: readonly { name: string; quantity: number }[],
  removed: readonly { name: string; quantity: number }[],
  result: OrderEditResult,
  currency: string,
  shippingLabel: string | null,
) {
  const units = (rows: readonly { quantity: number; name: string }[]) => rows.map((r) => `${r.quantity} × ${r.name}`).join(", ");
  const parts: string[] = [];
  const addedParts = [...(added.length ? [units(added)] : []), ...(shippingLabel ? [shippingLabel] : [])];
  if (addedParts.length) parts.push(`added ${addedParts.join(", ")} (${formatMoney(result.added.total, currency)} owed)`);
  if (removed.length) parts.push(`removed ${units(removed)}${result.amountRefunded > 0 ? ` (${formatMoney(result.amountRefunded, currency)} refunded)` : ""}`);
  // Both halves can be empty, and the banner invites exactly that: an edit that only ever meant to
  // take items off, whose refund was refused, is finished "as it stands" to clear the banner. It is
  // a real entry — the edit is closed and the merchant did it — so it says so instead of trailing
  // off after the colon.
  if (!parts.length) return "Order edited: nothing was added or removed";
  return `Order edited: ${parts.join("; ")}`;
}

/**
 * Apply one edit. `raw.id` is the idempotency key for the whole thing: the same submission twice
 * creates one `OrderEdit`, one `Refund` and one set of added lines, and the second call returns the
 * first result without writing anything.
 */
export async function editOrder(storeId: string, orderId: string, raw: unknown, userId: string | null): Promise<OrderEditResult> {
  const input = orderEditInputSchema.parse(raw);
  const editId = input.id;

  type RemovalLine = { lineItemId: string; quantity: number; restockType: "CANCEL" | "NO_RESTOCK" };
  type Money = { subtotal: number; tax: number; total: number };
  type Step1 =
    | { replayed: true; result: OrderEditResult }
    | {
        replayed: false;
        /** the removal half is already committed: a resumed edit whose refund went through */
        refunded: boolean;
        /**
         * What the added half has already put on the order, so a refusal can say so without
         * inviting a second copy of it — and **name what it was**. An edit that charged postage and
         * added no items was still told "the items you added are already on this order", which is a
         * sentence about items that do not exist.
         */
        wroteAdditions: "items" | "shipping" | null;
        /** the postage charge this attempt wrote, for the timeline entry the last transaction makes */
        shippingAdded: string | null;
        removed: Money;
        expectFulfilled: Record<string, number>;
        removalLines: RemovalLine[];
      };

  // ── 1) the additions, under the order lock and the InventoryLevel lock placeOrder takes ──
  const step1 = await db.$transaction(async (tx): Promise<Step1> => {
    await lockOrder(tx, storeId, orderId);
    const existing = await tx.orderEdit.findUnique({ where: { id: editId } });
    if (existing && (existing.orderId !== orderId || existing.storeId !== storeId)) throw new UserError("That edit belongs to another order");
    if (existing?.appliedAt) {
      const refund = existing.refundId ? await tx.refund.findUnique({ where: { id: existing.refundId }, select: { totalRefunded: true } }) : null;
      const replay: OrderEditResult = {
        orderEditId: existing.id,
        refundId: existing.refundId,
        added: { subtotal: existing.addedSubtotal, tax: existing.addedTax, total: existing.addedTotal },
        removed: { subtotal: existing.removedSubtotal, tax: existing.removedTax, total: existing.removedTotal },
        amountDue: existing.addedTotal,
        amountRefunded: refund?.totalRefunded ?? 0,
      };
      return { replayed: true, result: replay };
    }

    const order = await loadOrder(tx, storeId, orderId);
    // a resumed edit (its first attempt committed the additions but not the refund) only owes the
    // removal half; planning the additions again would gate them against stock they already took
    const resuming = Boolean(existing);
    const alreadyAdded = resuming ? await tx.lineItem.findMany({ where: { orderId, orderEditId: editId }, select: { variantId: true, quantity: true } }) : [];
    /** What a resume's first attempt already wrote: items if it wrote any, else the postage its total must then be. */
    const writtenKind = (): "items" | "shipping" | null => (alreadyAdded.length > 0 ? "items" : existing && existing.addedTotal > 0 ? "shipping" : null);
    // An item the merchant picked *after* the refusal belongs to no half of this edit: the added
    // half is written and closed. Dropping it silently would report a save that did less than the
    // screen asked for, so it is named and refused instead.
    if (resuming) {
      const locked = unwrittenAdditions(input.additions, addedByVariant(alreadyAdded));
      if (locked.length) throw new UserError(lockedAdditionsMessage(await variantNames(tx, storeId, locked)));
      if (input.shippingAdditions.length) throw new UserError(LOCKED_SHIPPING_MESSAGE);
    }
    // …and an attempt that got as far as the refund owes nothing more at all. Re-planning those
    // removals would measure them against rows the refund has already decremented, and refuse an
    // edit that is one transaction from done — with a message ("it has shipped") that isn't true.
    const committedRefund = resuming ? await tx.refund.findFirst({ where: { id: editId, orderId, storeId }, include: { lineItems: true } }) : null;
    if (committedRefund) {
      const subtotal = sum(committedRefund.lineItems.map((l) => l.subtotal));
      const tax = sum(committedRefund.lineItems.map((l) => l.totalTax));
      return {
        replayed: false,
        refunded: true,
        wroteAdditions: writtenKind(),
        shippingAdded: null,
        removed: { subtotal, tax, total: subtotal + (order.taxesIncluded ? 0 : tax) },
        expectFulfilled: {},
        removalLines: [],
      };
    }

    const request: OrderEditRequestInput = resuming ? { additions: [], removals: input.removals, shippingAdditions: [] } : input;
    const { state, variants } = await editState(tx, storeId, order, request.additions.map((a) => a.variantId));
    const plan = planOrderEdit(state, request);
    if (plan.errors.length) throw new UserError(plan.errors[0].message);
    if (!resuming && plan.empty) throw new UserError("Add or remove at least one item");

    const expectFulfilled = Object.fromEntries(plan.removals.map((r) => [r.lineItemId, order.lineItems.find((l) => l.id === r.lineItemId)!.fulfilledQuantity]));
    const removalLines: RemovalLine[] = plan.removals.map((r) => {
      const li = order.lineItems.find((l) => l.id === r.lineItemId)!;
      // an edit only ever removes unshipped units, so they go back the way a cancellation returns
      // them: committed → available at the fulfillment order's own location
      return { lineItemId: r.lineItemId, quantity: r.quantity, restockType: li.variant?.inventoryItem.tracked ? ("CANCEL" as const) : ("NO_RESTOCK" as const) };
    });

    const shippingAddition = plan.shippingAdditions[0] ?? null;
    if (!resuming) {
      await tx.orderEdit.create({
        data: {
          id: editId,
          storeId,
          orderId,
          reason: input.reason,
          notifyCustomer: input.notifyCustomer,
          // the postage is part of what this edit added: `addedTotal` is what the order page reads
          // to offer "Mark as paid" again, and what the edited-order email calls the new balance
          addedSubtotal: plan.added.subtotal + plan.addedShipping.price,
          addedTax: plan.added.tax + plan.addedShipping.tax,
          addedTotal: plan.amountDue,
          createdByUserId: userId,
        },
      });
      if (plan.additions.length) await writeAdditions(tx, storeId, order, plan, variants, editId, userId);
      if (shippingAddition) await writeShippingAddition(tx, storeId, order, shippingAddition);
      // the edit's last transaction describes the whole change: this one stays quiet
      await recomputeOrder(tx, orderId, { suppressOrderUpdated: true });
    }
    return {
      replayed: false,
      refunded: false,
      wroteAdditions: resuming ? writtenKind() : plan.additions.length > 0 ? "items" : shippingAddition ? "shipping" : null,
      shippingAdded: resuming ? null : (shippingAddition?.title ?? null),
      removed: { subtotal: plan.removed.subtotal, tax: plan.removed.tax, total: plan.removed.total },
      expectFulfilled,
      removalLines,
    };
  }, TX_OPTIONS);

  if (step1.replayed) return step1.result;

  // ── 2) the removals, through the refund engine (its own transaction, then Stripe) ──
  let refundId: string | null = step1.refunded ? editId : null;
  if (step1.removalLines.length) {
    try {
      const result = await createRefund(
        storeId,
        orderId,
        { lines: step1.removalLines, amount: null, notifyCustomer: false, reason: input.reason, idempotencyKey: editId },
        userId,
        { suppressOrderUpdated: true, expectFulfilled: step1.expectFulfilled },
      );
      refundId = result.refundId;
    } catch (e) {
      // The first transaction has already committed the added items. Telling the merchant to start
      // again would put a second copy of them on the order; the screen keeps this submission's id,
      // so saving again resumes this edit and only retries the half that failed.
      if (step1.wroteAdditions && e instanceof UserError) {
        // named by what was actually written: an edit that only charged postage added no items, and
        // telling the merchant to look for items that are not there is how they lose the thread
        const written = step1.wroteAdditions === "items" ? "The items you added are" : "The shipping charge you added is";
        throw new UserError(`${e.message} ${written} already on this order; change what you're taking off and save again to finish the edit.`);
      }
      throw e;
    }
  }

  // ── 3) apply the edit: link the refund, write the timeline entry, emit ──
  const finished = await db.$transaction(async (tx) => {
    await lockOrder(tx, storeId, orderId);
    const order = await tx.order.findFirstOrThrow({ where: { id: orderId, storeId }, select: { currencyCode: true, taxesIncluded: true } });
    const refund = refundId ? await tx.refund.findFirst({ where: { id: refundId, orderId, storeId }, select: { id: true, totalRefunded: true } }) : null;
    const applied = await tx.orderEdit.updateMany({
      where: { id: editId, appliedAt: null },
      data: {
        refundId: refund?.id ?? null,
        removedSubtotal: step1.removed.subtotal,
        removedTax: step1.removed.tax,
        removedTotal: step1.removed.total,
        appliedAt: new Date(),
      },
    });
    const edit = await tx.orderEdit.findUniqueOrThrow({ where: { id: editId } });
    const result: OrderEditResult = {
      orderEditId: edit.id,
      refundId: edit.refundId,
      added: { subtotal: edit.addedSubtotal, tax: edit.addedTax, total: edit.addedTotal },
      removed: { subtotal: edit.removedSubtotal, tax: edit.removedTax, total: edit.removedTotal },
      amountDue: edit.addedTotal,
      amountRefunded: refund?.totalRefunded ?? 0,
    };
    // a duplicate submission that raced this one has already described the edit
    if (applied.count === 0) return { result, queued: 0 };

    // what the edit actually wrote, whichever attempt wrote which half
    const [addedRows, removedRows] = await Promise.all([
      tx.lineItem.findMany({ where: { orderId, orderEditId: editId }, select: { name: true, quantity: true, discountedTotal: true, taxLines: { select: { price: true } } }, orderBy: { createdAt: "asc" } }),
      refund ? tx.refundLineItem.findMany({ where: { refundId: refund.id }, select: { quantity: true, lineItem: { select: { name: true } } }, orderBy: { id: "asc" } }) : Promise.resolve([]),
    ]);
    // A shipping charge leaves no marker saying which edit wrote it, so a resumed save names it by
    // arithmetic rather than by row: everything this edit added, less what its line items came to.
    const addedItemsTotal = sum(addedRows.map((r) => r.discountedTotal + (order.taxesIncluded ? 0 : sum(r.taxLines.map((t) => t.price)))));
    const shippingLabel = step1.shippingAdded ? `shipping "${step1.shippingAdded}"` : edit.addedTotal > addedItemsTotal ? "shipping" : null;
    const message = editMessage(
      addedRows,
      removedRows.map((r) => ({ name: r.lineItem.name, quantity: r.quantity })),
      result,
      order.currencyCode,
      shippingLabel,
    );
    await logOrderEvent(tx, storeId, orderId, "edited", message, { userId });
    let queued = await emitWebhook(tx, storeId, "ORDER_EDITS_CREATE", () => orderEditPayload(tx, storeId, edit.id));
    // one orders/updated for the edit itself: the two transactions before this one were told to stay
    // quiet, and nothing else in this one recomputes the order. (A card refund settling later emits
    // its own — the order really did change again when the money left.)
    queued += await emitOrderUpdated(tx, storeId, orderId);
    if (input.notifyCustomer) {
      await enqueue(tx, "SEND_EMAIL", { kind: "ORDER_EDITED", orderId, orderEditId: edit.id }, { storeId, uniqueKey: `order-edited:${edit.id}` });
    }
    return { result, queued };
  }, TX_OPTIONS);

  done(storeId, orderId);
  kickWebhooks(finished.queued);
  return finished.result;
}
