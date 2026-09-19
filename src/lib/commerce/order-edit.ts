/**
 * Order editing — docs/PLAN.md Appendix Q.
 *
 * Pure: plain data in, plain data out; no database, clock, randomness or I/O. The edit screen, the
 * preview action and the service all call `planOrderEdit`, so the number on screen is the number
 * that is written.
 *
 * The two halves of an edit are priced independently and are never netted against each other:
 *
 *   added   → what the customer now owes (collected with "Mark as paid" or a capture)
 *   removed → what goes back on the original payments, through the refund engine
 *
 * Netting them would mean handing `createRefund` an explicit amount, which records a
 * REFUND_DISCREPANCY adjustment — money the order says was refunded for no item. Both figures are
 * therefore reported side by side, and on a paid order both are non-zero at once.
 *
 * Removals are priced by `suggestRefund` itself, so an edit and a refund of the same units always
 * agree, down to the proration of an order-level discount. Additions are new lines at today's
 * catalogue price in the order's market, taxed at today's rates, with no discount at all.
 *
 * One postage charge may be added the same way (`shippingAdditions`), for the case that had no
 * workaround: over-charged postage already comes back through the refund screen's shipping rows,
 * while under-charged postage had nowhere to go but a second draft-order invoice. Only adding —
 * removing, re-rating, changing the delivery method and editing an existing line's price in place
 * are all out, and three orders refuse the addition outright rather than getting it wrong
 * (see `shippingBlockedReason`).
 */
import { marketPrice } from "./markets";
import { computeTax, type ComputedTaxLine, type TaxAddress, type TaxOverrideInput, type TaxRateInput } from "./tax";
import { suggestRefund, type RefundOrderState } from "./refunds";

/** What an order line looks like to the editor: how many units of it may still be taken off. */
export interface OrderEditLineState {
  id: string;
  name: string;
  currentQuantity: number;
  /** units still on an open fulfillment order — the pool `createRefund` takes unshipped units from */
  openRemaining: number;
  /**
   * units a live return is holding that are *still on the order*: they are on their way back and
   * cannot also be removed. A return the customer's refund already settled holds nothing here —
   * those units left `currentQuantity` when the refund committed.
   */
  heldByReturns: number;
}

/** A catalogue variant the merchant may add, with the stock that decides whether they may. */
export interface OrderEditVariantState {
  id: string;
  name: string;
  /** the catalogue price *before* the order's market adjustment */
  price: number;
  taxable: boolean;
  isGiftCard: boolean;
  collectionIds: readonly string[];
  requiresShipping: boolean;
  weightGrams: number;
  tracked: boolean;
  inventoryPolicy: "DENY" | "CONTINUE";
  /** available where this line would be committed; null when the item is not tracked */
  available: number | null;
}

/** Everything the plan reads off the order. */
export interface OrderEditState {
  cancelled: boolean;
  archived: boolean;
  taxesIncluded: boolean;
  taxExempt: boolean;
  /** the store charges tax on postage (Settings › Taxes); the order's items are taxed regardless */
  taxShipping: boolean;
  /** shipping lines the order already carries */
  shippingLineCount: number;
  /** the buyer collects in person, so there is no postage to charge for */
  isPickupOrder: boolean;
  /** a SHIPPING-class discount is on this order; its allocations would have to be re-evaluated */
  hasShippingDiscount: boolean;
  /** the adjustment baked into this order's prices, so an added line costs what the buyer paid */
  marketPriceAdjustmentBps: number;
  /** the destination the order was taxed at (pickup ?? shipping ?? billing ?? store) */
  taxAddress: TaxAddress | null;
  rates: readonly TaxRateInput[];
  overrides: readonly TaxOverrideInput[];
  lines: readonly OrderEditLineState[];
  variants: readonly OrderEditVariantState[];
  /** the refund engine's view of the order: removals are priced exactly as a refund would price them */
  refundState: RefundOrderState;
  /** the order's as-placed total; additions raise it, removals never lower it */
  totalPrice: number;
  currentTotalPrice: number;
  /** money kept on this order so far (received - refunded), so the new balance can be derived */
  netPayment: number;
  /** REFUND_DISCREPANCY adjustments already on the order: money refunded for no item */
  refundDiscrepancy: number;
}

export interface OrderEditRequest {
  additions: readonly { variantId: string; quantity: number }[];
  removals: readonly { lineItemId: string; quantity: number }[];
  /** one postage charge to put on the order; removing or re-rating an existing one is not offered */
  shippingAdditions: readonly { title: string; price: number }[];
}

export type OrderEditErrorCode =
  | "ORDER_CANCELLED"
  | "ORDER_ARCHIVED"
  | "EMPTY_EDIT"
  | "UNKNOWN_LINE"
  | "UNKNOWN_VARIANT"
  | "DUPLICATE_LINE"
  | "DUPLICATE_VARIANT"
  | "INVALID_QUANTITY"
  | "QUANTITY_EXCEEDS_REMOVABLE"
  | "INSUFFICIENT_STOCK"
  | "REFUND_ENGINE"
  /** this order can't carry another shipping charge at all (see `OrderEditPlan.shippingBlocked`) */
  | "SHIPPING_NOT_EDITABLE"
  | "INVALID_SHIPPING_TITLE"
  | "INVALID_SHIPPING_PRICE"
  /** an item was added to an edit whose first half is already saved; that half can't take more */
  | "RESUME_ADDITIONS_LOCKED";

export interface OrderEditError {
  code: OrderEditErrorCode;
  message: string;
  lineItemId?: string;
  variantId?: string;
}

export interface PlannedAddition {
  variantId: string;
  name: string;
  quantity: number;
  /** the catalogue price in this order's market */
  unitPrice: number;
  subtotal: number;
  taxLines: ComputedTaxLine[];
  tax: number;
  /** what the customer owes for this line (tax on top only when the order excludes it) */
  total: number;
  requiresShipping: boolean;
  weightGrams: number;
  taxable: boolean;
  isGiftCard: boolean;
  tracked: boolean;
}

export interface PlannedRemoval {
  lineItemId: string;
  name: string;
  quantity: number;
  subtotal: number;
  tax: number;
  total: number;
}

/**
 * A postage charge the merchant is putting on a placed order — the half of shipping-line editing
 * that has no workaround (over-charged postage already comes back through the refund screen's
 * shipping rows, under-charged postage had nowhere to go but a second draft-order invoice).
 *
 * It is priced like the order's own shipping line and never like an item: no discount is
 * re-evaluated, the price is what the merchant typed, and its tax rows belong to the shipping line.
 */
export interface PlannedShippingAddition {
  title: string;
  price: number;
  /** `lineId` is null on every one of them: computeTax marks shipping tax that way */
  taxLines: ComputedTaxLine[];
  tax: number;
  /** what the customer owes for it (tax on top only when the order excludes tax) */
  total: number;
}

/**
 * What an edit whose first transaction already committed has *already* written.
 *
 * Its items are on the order and inside every total the state carries, so a plan for such an edit
 * prices only the half a save would still write — and says so here, rather than pricing the whole
 * draft again against an order that already contains half of it.
 */
export interface OrderEditResume {
  /** the items the first attempt put on the order */
  additions: readonly PlannedAddition[];
  added: { subtotal: number; tax: number; total: number };
  /** the removal half went through too, so a save now only finishes the bookkeeping */
  refunded: boolean;
}

export interface OrderEditPlan {
  additions: PlannedAddition[];
  removals: PlannedRemoval[];
  /** at most one, and empty whenever `shippingBlocked` is set */
  shippingAdditions: PlannedShippingAddition[];
  added: { subtotal: number; tax: number; total: number };
  /**
   * The postage half of what was added, kept apart from `added` because the two land in different
   * columns: `added` raises the order's line-item columns, this one raises its shipping columns.
   * `amountDue` is the two together.
   */
  addedShipping: { price: number; tax: number; total: number };
  /**
   * Why this order can never take another shipping charge, whatever the request asks for — a
   * free-shipping discount, a second shipping line already on it, or a collection in person. The
   * screen reads it before anything is chosen, so the control is refused rather than offered and
   * then rejected. Null when a charge may be added.
   */
  shippingBlocked: string | null;
  /** `refundable` is what the order can still send back at all (received − already refunded) */
  removed: { subtotal: number; tax: number; total: number; refundable: number };
  /** what the customer owes for the added items — never reduced by the refund */
  amountDue: number;
  /** what goes back on the original payments — never reduced by what was added */
  amountToRefund: number;
  /** the order's as-placed total after the edit (what the order page prints) */
  newOrderTotal: number;
  /** the "current" total the status ladder and the outstanding balance are derived from */
  newCurrentTotal: number;
  /**
   * What the customer owes once this edit is saved — `Order.totalOutstanding` as `recomputeOrder`
   * will recompute it, not the old balance plus what was added. The two halves move it by different
   * amounts: everything added is owed, while a removal only lowers the balance by the part of it
   * that cannot come back as money (`removed.total - amountToRefund`).
   */
  newTotalOutstanding: number;
  errors: OrderEditError[];
  /** nothing was asked for */
  empty: boolean;
  /** set only when this plan resumes a half-saved edit; `added`/`amountDue` then cover the rest */
  resuming?: OrderEditResume;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * The largest number of units of a line an edit may take off.
 *
 * The unshipped count is `min(currentQuantity, openRemaining)` — the same two numbers `createRefund`
 * uses to decide how many units come off a fulfillment order — and deliberately *not*
 * `currentQuantity − fulfilledQuantity`, which stops being the unshipped count the moment a refund
 * takes shipped units off the line: `currentQuantity` drops while `fulfilledQuantity` stays, the
 * difference goes negative, and the screen refuses a unit that is unshipped and still sitting on an
 * open fulfillment order — with a reason ("it has shipped") that isn't true. Every settled return
 * leaves exactly that state behind, which is why the refund screen's loader already avoids it.
 */
export function removableUnits(line: OrderEditLineState): number {
  return Math.max(
    0,
    Math.min(
      // only units a fulfillment order still holds can leave one, and never more than the line has
      line.currentQuantity,
      line.openRemaining,
      // a unit the customer is posting back is already spoken for
      line.currentQuantity - line.heldByReturns,
    ),
  );
}

function validQuantity(quantity: number) {
  return Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 100_000;
}

/** Validate and price the removals; `suggestRefund` produces the money. */
function planRemovals(state: OrderEditState, request: OrderEditRequest, errors: OrderEditError[]) {
  const byId = new Map(state.lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const wanted: { lineItemId: string; quantity: number }[] = [];
  for (const r of request.removals) {
    const line = byId.get(r.lineItemId);
    if (!line) {
      errors.push({ code: "UNKNOWN_LINE", message: "That item isn't on this order", lineItemId: r.lineItemId });
      continue;
    }
    if (seen.has(r.lineItemId)) {
      errors.push({ code: "DUPLICATE_LINE", message: `${line.name} is listed more than once`, lineItemId: r.lineItemId });
      continue;
    }
    seen.add(r.lineItemId);
    if (!validQuantity(r.quantity)) {
      errors.push({ code: "INVALID_QUANTITY", message: `Enter a whole number of ${line.name} to remove`, lineItemId: r.lineItemId });
      continue;
    }
    const removable = removableUnits(line);
    if (r.quantity > removable) {
      errors.push({
        code: "QUANTITY_EXCEEDS_REMOVABLE",
        message: removable > 0 ? `Only ${removable} of ${line.name} can be removed` : `${line.name} can't be removed: it has shipped or is on a return`,
        lineItemId: r.lineItemId,
      });
      continue;
    }
    wanted.push({ lineItemId: r.lineItemId, quantity: r.quantity });
  }

  const suggested = suggestRefund(state.refundState, { refundLineItems: wanted, shipping: null });
  for (const e of suggested.errors) errors.push({ code: "REFUND_ENGINE", message: e.message, lineItemId: e.lineItemId ?? undefined });
  const removals: PlannedRemoval[] = suggested.lineItems.map((l) => ({
    lineItemId: l.lineItemId,
    name: byId.get(l.lineItemId)?.name ?? "",
    quantity: l.quantity,
    subtotal: l.subtotal,
    tax: l.totalTax,
    total: l.subtotal + (state.taxesIncluded ? 0 : l.totalTax),
  }));
  return {
    removals,
    removed: {
      subtotal: sum(removals.map((l) => l.subtotal)),
      tax: sum(removals.map((l) => l.tax)),
      // what the removed units are worth, whether or not the order can send that much back
      total: suggested.uncappedTotal,
      refundable: suggested.maxRefundable,
    },
    // capped at what was actually received: `createRefund` with amount null issues exactly this
    amountToRefund: suggested.total,
  };
}

/** Validate, price and tax the additions. */
function planAdditions(state: OrderEditState, request: OrderEditRequest, errors: OrderEditError[]) {
  const byId = new Map(state.variants.map((v) => [v.id, v]));
  const seen = new Set<string>();
  const wanted: { variant: OrderEditVariantState; quantity: number; subtotal: number }[] = [];
  for (const a of request.additions) {
    const variant = byId.get(a.variantId);
    if (!variant) {
      errors.push({ code: "UNKNOWN_VARIANT", message: "That product is no longer in your catalogue", variantId: a.variantId });
      continue;
    }
    if (seen.has(a.variantId)) {
      errors.push({ code: "DUPLICATE_VARIANT", message: `${variant.name} is listed more than once`, variantId: a.variantId });
      continue;
    }
    seen.add(a.variantId);
    if (!validQuantity(a.quantity)) {
      errors.push({ code: "INVALID_QUANTITY", message: `Enter a whole number of ${variant.name} to add`, variantId: a.variantId });
      continue;
    }
    // a variant that refuses to oversell must have the stock now: no money has moved yet, so this
    // is a hard stop rather than an out-of-stock hold (the same rule as the pre-payment checkout)
    if (variant.tracked && variant.inventoryPolicy === "DENY" && variant.available !== null && a.quantity > variant.available) {
      errors.push({
        code: "INSUFFICIENT_STOCK",
        message: variant.available > 0 ? `Only ${variant.available} of ${variant.name} available` : `${variant.name} is out of stock`,
        variantId: a.variantId,
      });
      continue;
    }
    wanted.push({ variant, quantity: a.quantity, subtotal: marketPrice(variant.price, state.marketPriceAdjustmentBps) * a.quantity });
  }

  // added lines carry no discount, so the taxable amount is simply what they cost
  const tax = computeTax({
    taxesIncluded: state.taxesIncluded,
    taxShipping: false,
    taxExempt: state.taxExempt,
    address: state.taxAddress,
    rates: state.rates,
    overrides: state.overrides,
    lines: wanted.map((w) => ({ lineId: w.variant.id, amount: w.subtotal, taxable: w.variant.taxable, isGiftCard: w.variant.isGiftCard, collectionIds: w.variant.collectionIds })),
    shipping: null,
  });

  const additions: PlannedAddition[] = wanted.map((w) => {
    const taxLines = tax.taxLines.filter((t) => t.lineId === w.variant.id);
    const lineTax = sum(taxLines.map((t) => t.price));
    return {
      variantId: w.variant.id,
      name: w.variant.name,
      quantity: w.quantity,
      unitPrice: marketPrice(w.variant.price, state.marketPriceAdjustmentBps),
      subtotal: w.subtotal,
      taxLines,
      tax: lineTax,
      total: w.subtotal + (state.taxesIncluded ? 0 : lineTax),
      requiresShipping: w.variant.requiresShipping,
      weightGrams: w.variant.weightGrams,
      taxable: w.variant.taxable,
      isGiftCard: w.variant.isGiftCard,
      tracked: w.variant.tracked,
    };
  });
  return {
    additions,
    added: {
      subtotal: sum(additions.map((l) => l.subtotal)),
      tax: sum(additions.map((l) => l.tax)),
      total: sum(additions.map((l) => l.total)),
    },
  };
}

const NO_SHIPPING_ADDITION = { price: 0, tax: 0, total: 0 } as const;

/**
 * Why this order can never take another shipping charge, or null when it can.
 *
 * All three are hard refusals rather than warnings, and each one names something the v1 of this
 * feature deliberately does not do:
 *
 * - a SHIPPING-class discount would have to be re-evaluated against the new line, and re-running it
 *   rewrites allocations the refund engine prorates against;
 * - a second shipping line already has no owner in the edit service — `deliveryPlan` and the tax
 *   address both read the order's *first* shipping line — so a third is a shape nothing reads;
 * - a collected order has no postage: charging for it would say something untrue on the order.
 */
function shippingBlockedReason(state: OrderEditState): string | null {
  if (state.hasShippingDiscount) return "This order has a shipping discount on it, so a shipping charge can't be added. Invoice the postage as a draft order instead.";
  if (state.isPickupOrder) return "This order is collected in person, so there's no shipping to charge for.";
  if (state.shippingLineCount > 1) return "This order already carries more than one shipping charge, so another can't be added.";
  return null;
}

/** Validate and tax the one postage charge an edit may add. */
function planShippingAdditions(state: OrderEditState, request: OrderEditRequest, blocked: string | null, errors: OrderEditError[]) {
  const none = { shippingAdditions: [] as PlannedShippingAddition[], addedShipping: { ...NO_SHIPPING_ADDITION } };
  const wanted = request.shippingAdditions;
  if (wanted.length === 0) return none;
  if (blocked) {
    errors.push({ code: "SHIPPING_NOT_EDITABLE", message: blocked });
    return none;
  }
  // One per save, so an order can never gain the two lines the refusal above then refuses for ever.
  if (wanted.length > 1) {
    errors.push({ code: "SHIPPING_NOT_EDITABLE", message: "You can add one shipping charge in one edit" });
    return none;
  }
  const [s] = wanted;
  const title = s.title.trim();
  if (!title) {
    errors.push({ code: "INVALID_SHIPPING_TITLE", message: "Name the shipping charge" });
    return none;
  }
  if (!Number.isSafeInteger(s.price) || s.price < 0) {
    errors.push({ code: "INVALID_SHIPPING_PRICE", message: "Enter a whole amount for the shipping charge" });
    return none;
  }

  // taxed exactly as the order's own postage was: the store's shipping setting, the order's stored
  // taxesIncluded/taxExempt, and the rates for the address the order was taxed at
  const tax = computeTax({
    taxesIncluded: state.taxesIncluded,
    taxShipping: state.taxShipping,
    taxExempt: state.taxExempt,
    address: state.taxAddress,
    rates: state.rates,
    overrides: state.overrides,
    lines: [],
    shipping: { amount: s.price },
  });
  const taxLines = tax.taxLines.filter((t) => t.lineId === null);
  const lineTax = sum(taxLines.map((t) => t.price));
  const addition: PlannedShippingAddition = {
    title,
    price: s.price,
    taxLines,
    tax: lineTax,
    total: s.price + (state.taxesIncluded ? 0 : lineTax),
  };
  return { shippingAdditions: [addition], addedShipping: { price: addition.price, tax: addition.tax, total: addition.total } };
}

/** The whole edit, priced. Every error is reported; nothing throws. */
export function planOrderEdit(state: OrderEditState, request: OrderEditRequest): OrderEditPlan {
  const errors: OrderEditError[] = [];
  const empty = request.additions.length === 0 && request.removals.length === 0 && request.shippingAdditions.length === 0;
  if (state.cancelled) errors.push({ code: "ORDER_CANCELLED", message: "Cancelled orders can't be edited" });
  if (state.archived) errors.push({ code: "ORDER_ARCHIVED", message: "Unarchive this order before editing it" });

  const shippingBlocked = shippingBlockedReason(state);
  const { additions, added } = planAdditions(state, request, errors);
  const { shippingAdditions, addedShipping } = planShippingAdditions(state, request, shippingBlocked, errors);
  const { removals, removed, amountToRefund } = planRemovals(state, request, errors);
  if (!empty && additions.length === 0 && removals.length === 0 && shippingAdditions.length === 0 && errors.length === 0) {
    errors.push({ code: "EMPTY_EDIT", message: "Add or remove at least one item" });
  }

  // everything added is owed, whether it is an item or the postage to send it
  const amountDue = added.total + addedShipping.total;
  const newCurrentTotal = state.currentTotalPrice + amountDue - removed.total;
  return {
    additions,
    removals,
    shippingAdditions,
    added,
    addedShipping,
    shippingBlocked,
    removed,
    amountDue,
    amountToRefund,
    newOrderTotal: state.totalPrice + amountDue,
    newCurrentTotal,
    // the same two steps financialAggregates takes: what is owed for the items, less money kept.
    // A card refund settles a moment later, so on a Stripe order this is the balance once it does.
    newTotalOutstanding: Math.max(0, Math.max(0, newCurrentTotal - state.refundDiscrepancy) - (state.netPayment - amountToRefund)),
    errors,
    empty,
  };
}
