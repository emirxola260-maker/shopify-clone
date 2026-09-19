import "server-only";
import { createHash } from "node:crypto";
import { SHIPPING_TARGET, type DiscountDefinition, type DiscountRejectReason } from "@/lib/commerce/discounts";
import { canonicalJson, priceCart, type PricingInput, type PricingResult } from "@/lib/commerce/pricing";
import { UserError } from "@/lib/action";
import { formatMoney } from "@/lib/money";
import { planGiftCardPayments } from "@/lib/commerce/gift-cards";
import { giftCardProblem, giftCardRejectionMessage } from "@/server/modules/gift-cards";
import type { AddressInput } from "@/server/modules/orders/core";
import type { PlaceOrderAllocation, PlaceOrderDiscountApplication, PlaceOrderInput, PlaceOrderLine, PlaceOrderShipping, PlaceOrderTaxLine } from "@/server/modules/orders/place";
import type { CheckoutContext } from "./context";

/**
 * Bridges the loaded checkout context, the pure pricing engine and the order writer:
 * builds the engine input, turns a priced cart into the frozen order snapshot (Appendix C
 * "Pricing freeze") and explains problems in buyer-facing words.
 */

export function pricingInputFor(ctx: CheckoutContext): PricingInput {
  const ship = ctx.cart.shippingAddress;
  const bill = ctx.cart.billingAddress;
  return {
    taxesIncluded: ctx.store.taxesIncluded,
    taxShipping: ctx.store.taxShipping,
    taxExempt: ctx.cart.taxExempt,
    now: ctx.now,
    customerId: ctx.cart.customerId,
    email: ctx.cart.email,
    usedDiscountIds: ctx.usedDiscountIds,
    lines: ctx.lines.map((l) => ({
      id: l.id,
      variantId: l.variantId,
      productId: l.productId,
      collectionIds: l.collectionIds,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxable: l.taxable,
      requiresShipping: l.requiresShipping,
      weightGrams: l.weightGrams,
      isGiftCard: l.isGiftCard,
      inventoryItemId: l.inventoryItemId,
      tracked: l.tracked,
      inventoryPolicy: l.inventoryPolicy,
      deliveryProfileId: l.deliveryProfileId,
      purchasable: l.purchasable,
    })),
    codes: ctx.codes.map((c) => ({ code: c.code, discount: c.discount })),
    automatic: ctx.automatic,
    deliveryMode: ctx.cart.selectedDeliveryMethodType === "PICK_UP" ? "PICKUP" : "SHIP",
    shippingAddress: ship ? { countryCode: ship.countryCode, provinceCode: ship.provinceCode } : null,
    billingAddress: bill ? { countryCode: bill.countryCode, provinceCode: bill.provinceCode } : null,
    storeAddress: ctx.store.countryCode ? { countryCode: ctx.store.countryCode, provinceCode: ctx.store.provinceCode } : null,
    selectedDeliveryHandle: ctx.cart.selectedDeliveryHandle,
    locations: ctx.locations,
    stock: ctx.stockLevels,
    profiles: ctx.profiles,
    pickupLocations: ctx.pickupLocations.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive, localPickupEnabled: p.localPickupEnabled, pickupTime: p.pickupTime, instructions: p.instructions, address: p.address })),
    taxRates: ctx.taxRates,
    taxOverrides: ctx.taxOverrides,
  };
}

export function priceContext(ctx: CheckoutContext) {
  return priceCart(pricingInputFor(ctx));
}

// ───────────────────────── gift cards ─────────────────────────

/**
 * What each applied gift card pays for this priced checkout. Cards that can no longer be spent
 * (deactivated, expired, empty, another currency) stay listed with the reason and pay nothing.
 */
export function giftCardsFor(ctx: CheckoutContext, pricing: PricingResult) {
  const priced = new Map(pricing.lines.map((l) => [l.id, l]));
  const giftCardLines = ctx.lines.filter((l) => l.isGiftCard).reduce((s, l) => s + (priced.get(l.id)?.discountedTotal ?? l.unitPrice * l.quantity), 0);
  const checked = ctx.giftCards.map((card) => ({ card, problem: ctx.store.giftCardsEnabled === false ? ("DISABLED" as const) : giftCardProblem(card, ctx.store.currencyCode, ctx.now) }));
  const plan = planGiftCardPayments(
    pricing.totals.total,
    giftCardLines,
    checked.filter((c) => !c.problem).map((c) => ({ id: c.card.id, balance: c.card.balance })),
  );
  const paid = new Map(plan.payments.map((p) => [p.giftCardId, p.amount]));
  return {
    cards: checked.map(({ card, problem }) => ({
      id: card.id,
      lastCharacters: card.lastCharacters,
      balance: card.balance,
      amount: paid.get(card.id) ?? 0,
      problem: problem ? giftCardRejectionMessage(problem) : null,
    })),
    payments: plan.payments.filter((p) => p.amount > 0),
    covered: plan.covered,
    amountDue: plan.amountDue,
  };
}

// ───────────────────────── buyer-facing wording ─────────────────────────

/** Buyer-facing reason a code doesn't apply; `discount` refines the wording when it is known. */
export function rejectMessage(reason: DiscountRejectReason, discount?: Pick<DiscountDefinition, "customerSelectionType"> | null) {
  switch (reason) {
    case "NOT_FOUND":
      return "Enter a valid discount code";
    case "EXPIRED_OR_SCHEDULED":
      return "This discount code isn't active right now";
    case "CUSTOMER_NOT_ELIGIBLE":
      return "This discount isn't available for your account";
    case "USAGE_LIMIT_REACHED":
      return "This discount code has reached its usage limit";
    case "CUSTOMER_REQUIRED":
      // once-per-customer codes only need to know who is buying; customer-specific ones need an account
      return discount?.customerSelectionType === "CUSTOMERS" ? "Log in to use this discount code" : "Enter your email to use this discount code";
    case "ALREADY_USED":
      return "You've already used this discount code";
    case "MIN_SUBTOTAL":
      return "Your cart doesn't meet the minimum purchase for this code";
    case "MIN_QUANTITY":
      return "Add more eligible items to use this code";
    case "BXGY_PREREQ":
      return "Add the qualifying items to use this code";
    case "DESTINATION":
      return "This code isn't valid for your shipping address";
    case "NO_ENTITLED_ITEMS":
      return "This code isn't valid for the items in your cart";
    case "NOT_COMBINABLE":
      return "This code can't be combined with the other discounts in your cart";
  }
}

/** Blocking problems worded for the buyer (address/delivery gaps are shown in their own sections). */
export function problemMessages(ctx: CheckoutContext, pricing: PricingResult): string[] {
  const title = (lineId: string) => {
    const l = ctx.lines.find((x) => x.id === lineId);
    return l ? `${l.title}${l.variantTitle ? ` (${l.variantTitle})` : ""}` : "An item";
  };
  const out: string[] = [];
  for (const p of pricing.problems) {
    if (p.code === "UNAVAILABLE") out.push(`${title(p.lineId)} is no longer available.`);
    if (p.code === "OUT_OF_STOCK") out.push(`${title(p.lineId)} doesn't have enough stock for the quantity in your cart.`);
    if (p.code === "EMPTY") out.push("Your cart is empty.");
    if (p.code === "NO_PICKUP_LOCATION") out.push("No pickup location has everything in your cart. Choose shipping instead.");
  }
  return out;
}

/** Throw a UserError describing the first thing that stops this checkout from being paid. */
export function assertReadyToPay(ctx: CheckoutContext, pricing: PricingResult) {
  const blocking = problemMessages(ctx, pricing);
  if (blocking.length) throw new UserError(blocking[0]);
  /**
   * "Accounts required" is a page-level redirect on the checkout page, and the server actions behind
   * it need nothing but the cart cookie — so this is the belt behind that redirect, on the one path
   * both payment routes share. It costs no query: the setting and the customer are already loaded.
   *
   * What it asserts is exactly "this cart is linked to a customer", which is not the same as "a
   * session is live". What closes the gap between the two is at the other end: `endCustomerSession`
   * (customer-accounts/session.ts) unlinks the cart when the logout button is what ended the
   * session, so a surviving cart cookie no longer carries a customer this guard would accept. This
   * assertion is still the narrower one, and deliberately: it is the belt, not the session check.
   */
  if (ctx.store.customerAccounts === "REQUIRED" && !ctx.cart.customer) throw new UserError("Log in to complete this order");
  if (!ctx.cart.email) throw new UserError("Enter your email");
  const requiresShipping = pricing.totals.requiresShipping;
  const pickup = pricing.delivery.selected?.type === "PICK_UP";
  if (requiresShipping && !pickup) {
    const a = ctx.cart.shippingAddress;
    if (!a) throw new UserError("Enter a shipping address");
    if (ctx.settings.nameRequirement === "firstAndLast" && !a.firstName) throw new UserError("Enter a first name");
    if (ctx.settings.company === "required" && !a.company) throw new UserError("Enter a company name");
    if (ctx.settings.address2 === "required" && !a.address2) throw new UserError("Enter an apartment, suite, etc.");
    if (ctx.settings.phone === "required" && !a.phone && !ctx.cart.phone) throw new UserError("Enter a phone number");
    if (pricing.problems.some((p) => p.code === "UNSHIPPABLE")) throw new UserError("We don't ship to this address yet");
  }
  if (requiresShipping && pricing.problems.some((p) => p.code === "NO_PICKUP_LOCATION")) throw new UserError("No pickup location has everything in your cart");
  if (requiresShipping && !pricing.delivery.selected) throw new UserError("Choose a delivery method");
}

// ───────────────────────── frozen order snapshot ─────────────────────────

export type OrderSnapshot = {
  version: 1;
  currencyCode: string;
  taxesIncluded: boolean;
  taxExempt: boolean;
  email: string | null;
  phone: string | null;
  acceptsMarketing: boolean;
  customerId: string | null;
  customerLocale: string | null;
  shippingAddress: AddressInput | null;
  billingAddress: AddressInput | null;
  note: string | null;
  lines: PlaceOrderLine[];
  applications: PlaceOrderDiscountApplication[];
  allocations: PlaceOrderAllocation[];
  shipping: PlaceOrderShipping | null;
  taxLines: PlaceOrderTaxLine[];
  total: number;
  /** gift cards paying part of the total (in the order they were applied) */
  giftCards?: { giftCardId: string; lastCharacters: string; amount: number }[];
  /** total minus gift cards: what the card or manual payment covers */
  amountDue?: number;
  /** stock to hold while the buyer pays: (item, location) quantities from routing */
  reservations: { inventoryItemId: string; locationId: string; quantity: number }[];
  /**
   * What the buyer was priced in (optional everywhere, so a snapshot frozen before markets existed
   * still parses at version 1, and a store with no markets hashes exactly as it did before).
   * Money stays in `currencyCode`: the presentment pair is what the storefront *printed*.
   */
  marketId?: string;
  marketPriceAdjustmentBps?: number;
  presentmentCurrencyCode?: string;
  presentmentExchangeRate?: string;
};

export function buildSnapshot(ctx: CheckoutContext, pricing: PricingResult): OrderSnapshot {
  const byId = new Map(ctx.lines.map((l) => [l.id, l]));
  const priced = new Map(pricing.lines.map((l) => [l.id, l]));

  // keep every accepted code (usage counts even at 0) but drop automatic discounts worth nothing
  const kept = pricing.discounts.applications.filter((a) => a.type === "DISCOUNT_CODE" || a.totalAllocated > 0);
  const newIndex = new Map(kept.map((a, i) => [a.index, i]));
  const redeemIdByCode = new Map(ctx.codes.map((c) => [c.code, c.redeemCodeId]));
  const applications: PlaceOrderDiscountApplication[] = kept.map((a) => ({
    index: newIndex.get(a.index)!,
    type: a.type,
    discountId: a.discountId,
    redeemCodeId: a.code ? (redeemIdByCode.get(a.code) ?? null) : null,
    title: a.title,
    code: a.code,
    description: null,
    discountClass: a.discountClass,
    allocationMethod: a.allocationMethod,
    targetSelection: a.targetSelection,
    targetType: a.targetType,
    valueType: a.valueType,
    percentageBps: a.valueType === "PERCENTAGE" ? a.value : null,
    amount: a.valueType === "FIXED_AMOUNT" ? a.value : null,
  }));
  const allocations: PlaceOrderAllocation[] = pricing.discounts.allocations
    .filter((a) => newIndex.has(a.applicationIndex) && a.amount > 0)
    .map((a) => ({ applicationIndex: newIndex.get(a.applicationIndex)!, lineKey: a.target === SHIPPING_TARGET ? null : a.target, amount: a.amount }));

  const selected = pricing.delivery.selected;
  const shipping: PlaceOrderShipping | null =
    selected && selected.type !== "NONE"
      ? {
          title: selected.title,
          code: selected.type === "PICK_UP" ? "pickup" : selected.handle,
          handle: selected.handle,
          deliveryMethodType: selected.type,
          pickupLocationId: selected.pickupLocationId ?? null,
          originalPrice: pricing.totals.shippingBeforeDiscount ?? 0,
          discountedPrice: pricing.totals.shipping ?? 0,
        }
      : null;

  const gift = giftCardsFor(ctx, pricing);
  const lastFour = new Map(gift.cards.map((c) => [c.id, c.lastCharacters]));

  const reservations = new Map<string, { inventoryItemId: string; locationId: string; quantity: number }>();
  for (const g of pricing.routing) {
    for (const l of g.lines) {
      if (!l.tracked || !l.inventoryItemId) continue;
      const key = `${l.inventoryItemId}:${g.locationId}`;
      const r = reservations.get(key) ?? { inventoryItemId: l.inventoryItemId, locationId: g.locationId, quantity: 0 };
      r.quantity += l.quantity;
      reservations.set(key, r);
    }
  }

  const market = ctx.market;
  return {
    version: 1,
    currencyCode: ctx.store.currencyCode,
    taxesIncluded: ctx.store.taxesIncluded,
    taxExempt: ctx.cart.taxExempt,
    email: ctx.cart.email,
    phone: ctx.cart.phone ?? ctx.cart.shippingAddress?.phone ?? null,
    acceptsMarketing: ctx.cart.acceptsMarketing,
    customerId: ctx.cart.customerId,
    customerLocale: ctx.cart.customerLocale,
    shippingAddress: selected?.type === "PICK_UP" ? null : ctx.cart.shippingAddress,
    billingAddress: ctx.cart.billingAddress ?? ctx.cart.shippingAddress,
    note: ctx.cart.note,
    lines: ctx.lines.map((l) => ({
      key: l.id,
      variantId: l.variantId,
      productId: l.productId,
      title: l.title,
      variantTitle: l.variantTitle,
      sku: l.sku,
      vendor: l.vendor,
      imageUrl: l.imageUrl,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountedTotal: priced.get(l.id)?.discountedTotal ?? l.unitPrice * l.quantity,
      taxable: l.taxable,
      requiresShipping: l.requiresShipping,
      weightGrams: l.weightGrams,
      inventoryItemId: byId.get(l.id)?.inventoryItemId ?? null,
      tracked: l.tracked,
      inventoryPolicy: l.inventoryPolicy,
      isGiftCard: l.isGiftCard,
      /**
       * `undefined` and not `[]` when the line carries none, which is nearly every line. This
       * snapshot is hashed into the payment key, `canonicalJson` drops undefined keys (and keeps
       * empty arrays), so a field that appeared on every line would change every hash — retiring
       * every PaymentIntent frozen across the deploy that added it and telling those buyers, with
       * nothing having changed, that their order did.
       */
      customAttributes: l.attributes.length ? l.attributes : undefined,
    })),
    applications,
    allocations,
    shipping,
    taxLines: pricing.tax.taxLines.map((t) => ({ lineKey: t.lineId, title: t.title, ratePpm: t.ratePpm, price: t.price, taxRateId: t.taxRateId })),
    total: pricing.totals.total,
    giftCards: gift.payments.map((p) => ({ giftCardId: p.giftCardId, lastCharacters: lastFour.get(p.giftCardId) ?? "", amount: p.amount })),
    amountDue: gift.amountDue,
    reservations: [...reservations.values()],
    ...(market.id ? { marketId: market.id } : {}),
    ...(market.priceAdjustmentBps ? { marketPriceAdjustmentBps: market.priceAdjustmentBps } : {}),
    ...(market.displayCurrency && market.displayRate ? { presentmentCurrencyCode: market.displayCurrency, presentmentExchangeRate: market.displayRate } : {}),
  };
}

/**
 * The payment key: what the buyer agreed to pay, and nothing else. The presentment pair is left out
 * on purpose — it is what the storefront *printed*, and can never change what the card is charged.
 * Hashing it would make a merchant retyping an exchange rate tell every buyer in mid-checkout that
 * "your order changed", and retire a perfectly good PaymentIntent for the identical amount.
 */
export function hashSnapshot(snapshot: OrderSnapshot) {
  // canonicalJson drops undefined keys, so this hashes exactly as a snapshot that never had them
  const charged = { ...snapshot, presentmentCurrencyCode: undefined, presentmentExchangeRate: undefined };
  return createHash("sha256").update(canonicalJson(charged)).digest("hex");
}

export function parseSnapshot(json: unknown): OrderSnapshot | null {
  if (!json || typeof json !== "object" || (json as { version?: unknown }).version !== 1) return null;
  return json as OrderSnapshot;
}

/** The order-writer input for a frozen snapshot (payment and source are added by the caller). */
export function snapshotToOrder(snapshot: OrderSnapshot): Omit<PlaceOrderInput, "storeId" | "payment" | "paymentTaken" | "sourceName"> {
  return {
    currencyCode: snapshot.currencyCode,
    taxesIncluded: snapshot.taxesIncluded,
    taxExempt: snapshot.taxExempt,
    email: snapshot.email,
    phone: snapshot.phone,
    customerId: snapshot.customerId,
    acceptsMarketing: snapshot.acceptsMarketing,
    customerLocale: snapshot.customerLocale,
    shippingAddress: snapshot.shippingAddress,
    billingAddress: snapshot.billingAddress,
    lines: snapshot.lines,
    applications: snapshot.applications,
    allocations: snapshot.allocations,
    shipping: snapshot.shipping,
    taxLines: snapshot.taxLines,
    expectedTotal: snapshot.total,
    note: snapshot.note,
    giftCards: (snapshot.giftCards ?? []).map((g) => ({ giftCardId: g.giftCardId, amount: g.amount })),
    marketId: snapshot.marketId ?? null,
    marketPriceAdjustmentBps: snapshot.marketPriceAdjustmentBps ?? 0,
    presentmentCurrencyCode: snapshot.presentmentCurrencyCode ?? null,
    presentmentExchangeRate: snapshot.presentmentExchangeRate ?? null,
  };
}

/** What the card or manual payment has to cover (snapshots from before gift cards: the total). */
export const amountDueOf = (snapshot: OrderSnapshot) => snapshot.amountDue ?? snapshot.total;

export const describeTotal = (snapshot: OrderSnapshot) => formatMoney(snapshot.total, snapshot.currencyCode);
