/**
 * Checkout pricing orchestrator — docs/PLAN.md Appendix C ("Pricing freeze") with F, G and H.
 *
 * Pure: plain data in, plain data out; no database, clock or randomness (the caller passes `now`).
 * Composes the engines in a fixed order:
 *   1. routing (Appendix D) decides where each line ships from and which lines are short;
 *   2. discounts (F) without a shipping price give the product and order discounts;
 *   3. delivery options (G) are priced on the discounted lines and the selection is revalidated;
 *   4. discounts run again with the selected shipping price so SHIPPING-class discounts apply
 *      (repeated once more if that changed the line totals the rates were based on);
 *   5. tax (H) is computed on lines net of every line-level discount and on discounted shipping,
 *      using the pickup location's address for pickup orders.
 * Money is integer minor units. The result is JSON-serializable except the `now` echo is absent.
 */
import { evaluateDiscounts, type DiscountCartLine, type DiscountDefinition, type DiscountEvaluation, type EnteredDiscountCode } from "./discounts";
import { canSupplyAll, indexStock, routeLines, type InventoryPolicy, type RoutedGroup, type RoutingLocation, type StockLevel, type StockMap } from "./routing";
import { resolveDeliveryOptions, revalidateDeliveryOption, type DeliveryOption, type DeliveryProfileInput, type PickupAddress, type ShippableLineInput } from "./shipping";
import { computeTax, pickTaxAddress, type ComputedTaxLine, type TaxAddress, type TaxOverrideInput, type TaxRateInput } from "./tax";

/** A cart line with everything the engines need. */
export type PricingLine = {
  id: string;
  variantId: string;
  productId: string;
  collectionIds: readonly string[];
  quantity: number;
  /** undiscounted unit price */
  unitPrice: number;
  taxable: boolean;
  requiresShipping: boolean;
  /** one unit */
  weightGrams: number;
  isGiftCard: boolean;
  inventoryItemId: string | null;
  tracked: boolean;
  inventoryPolicy: InventoryPolicy;
  /** null = the default (general) delivery profile */
  deliveryProfileId: string | null;
  /** product is active and published */
  purchasable: boolean;
};

export type PricingPickupLocation = {
  id: string;
  name: string;
  isActive: boolean;
  localPickupEnabled: boolean;
  pickupTime?: string | null;
  instructions?: string | null;
  address: PickupAddress | null;
};

export type PricingInput = {
  taxesIncluded: boolean;
  taxShipping: boolean;
  taxExempt: boolean;
  now: Date;
  customerId: string | null;
  email: string | null;
  /** discounts this customer/email already redeemed */
  usedDiscountIds: readonly string[];
  lines: readonly PricingLine[];
  /** entered codes in entry order, each resolved to its discount (null = unknown code) */
  codes: readonly EnteredDiscountCode[];
  automatic: readonly DiscountDefinition[];
  deliveryMode: "SHIP" | "PICKUP";
  shippingAddress: TaxAddress | null;
  billingAddress: TaxAddress | null;
  storeAddress: TaxAddress | null;
  selectedDeliveryHandle: string | null;
  locations: readonly RoutingLocation[];
  /** InventoryLevel.available rows plus this cart's own reservations (summed by indexStock) */
  stock: readonly StockLevel[];
  profiles: readonly DeliveryProfileInput[];
  pickupLocations: readonly PricingPickupLocation[];
  taxRates: readonly TaxRateInput[];
  taxOverrides: readonly TaxOverrideInput[];
};

export type PricingProblem =
  | { code: "EMPTY" }
  | { code: "UNAVAILABLE"; lineId: string }
  | { code: "OUT_OF_STOCK"; lineId: string }
  | { code: "NEEDS_ADDRESS" }
  | { code: "UNSHIPPABLE" }
  | { code: "NO_PICKUP_LOCATION" }
  | { code: "NO_DELIVERY_SELECTED" };

export type PricedLine = {
  id: string;
  quantity: number;
  unitPrice: number;
  originalTotal: number;
  /** PRODUCT-class discounts */
  productDiscount: number;
  /** originalTotal − productDiscount */
  discountedTotal: number;
  /** this line's share of ORDER-class discounts */
  orderDiscountAllocated: number;
  /** false when the line can't be bought as is (sold out under DENY, or product unavailable) */
  available: boolean;
};

export type PricingTotals = {
  subtotalBeforeDiscounts: number;
  productDiscount: number;
  orderDiscount: number;
  /** after product and order discounts, before shipping and tax */
  subtotal: number;
  /** selected option price before SHIPPING discounts; null when nothing is selected */
  shippingBeforeDiscount: number | null;
  shippingDiscount: number;
  shipping: number | null;
  totalTax: number;
  /** the part of the tax added on top of prices (0 when prices include tax) */
  taxAddedToTotal: number;
  total: number;
  totalWeightGrams: number;
  itemCount: number;
  requiresShipping: boolean;
};

export type PricingResult = {
  lines: PricedLine[];
  discounts: DiscountEvaluation;
  delivery: {
    /** options for the current delivery mode, cheapest first */
    options: DeliveryOption[];
    selected: DeliveryOption | null;
    unshippable: boolean;
    needsAddress: boolean;
    /** some location can hand over the whole order */
    pickupAvailable: boolean;
  };
  /** future fulfillment orders (use for reservations); follows the selected pickup location */
  routing: RoutedGroup<PricingLine>[];
  tax: { taxLines: ComputedTaxLine[]; totalTax: number; taxAddedToTotal: number };
  totals: PricingTotals;
  problems: PricingProblem[];
};

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

function discountLines(lines: readonly PricingLine[]): DiscountCartLine[] {
  return lines.map((l) => ({ id: l.id, productId: l.productId, variantId: l.variantId, collectionIds: l.collectionIds, quantity: l.quantity, unitPrice: l.unitPrice, isGiftCard: l.isGiftCard }));
}

function runDiscounts(input: PricingInput, selectedShippingPrice: number | null, shippingCountryCode: string | null) {
  return evaluateDiscounts({
    lines: discountLines(input.lines),
    codes: input.codes,
    automatic: input.automatic,
    context: {
      now: input.now,
      customerId: input.customerId,
      email: input.email,
      usedDiscountIds: input.usedDiscountIds,
      shippingCountryCode,
      selectedShippingPrice,
    },
  });
}

/** Line totals net of product and order discounts, keyed by line id. */
function netTotals(evaluation: DiscountEvaluation) {
  return new Map(evaluation.lines.map((l) => [l.lineId, l.discountedTotal - l.orderDiscountAllocated]));
}

function sameNetTotals(a: DiscountEvaluation, b: DiscountEvaluation) {
  const x = netTotals(a);
  const y = netTotals(b);
  return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
}

function deliveryFor(input: PricingInput, groups: RoutedGroup<PricingLine>[], stock: StockMap, evaluation: DiscountEvaluation) {
  const net = netTotals(evaluation);
  const shippable: ShippableLineInput[] = groups.flatMap((g) =>
    g.lines
      .filter((l) => l.requiresShipping)
      .map((l) => ({ locationId: g.locationId, deliveryProfileId: l.deliveryProfileId, discountedTotal: net.get(l.id) ?? l.unitPrice * l.quantity, quantity: l.quantity, weightGrams: l.weightGrams })),
  );
  const needingStock = input.lines.filter((l) => l.requiresShipping);
  const result = resolveDeliveryOptions({
    destination: input.shippingAddress ? { countryCode: input.shippingAddress.countryCode, provinceCode: input.shippingAddress.provinceCode } : null,
    lines: shippable,
    profiles: input.profiles,
    pickupLocations: input.pickupLocations.map((p) => ({
      id: p.id,
      name: p.name,
      isActive: p.isActive,
      localPickupEnabled: p.localPickupEnabled,
      canSupplyAll: canSupplyAll(needingStock, p.id, stock),
      pickupTime: p.pickupTime ?? null,
      instructions: p.instructions ?? null,
      address: p.address,
    })),
  });
  const pickups = result.options.filter((o) => o.type === "PICK_UP");
  const shipping = result.options.filter((o) => o.type !== "PICK_UP");
  const options = input.deliveryMode === "PICKUP" && shippable.length > 0 ? pickups : shipping;
  // keep a valid earlier choice; otherwise preselect the cheapest option (Shopify behaviour)
  const selected = revalidateDeliveryOption(input.selectedDeliveryHandle, options) ?? options[0] ?? null;
  return { result, options, selected, pickupAvailable: pickups.length > 0 };
}

export function priceCart(input: PricingInput): PricingResult {
  const stock = indexStock(input.stock);
  const shipRouting = routeLines({ lines: input.lines, locations: input.locations, stock });
  const shortIds = new Set(shipRouting.flatMap((g) => g.lines.filter((l) => l.insufficientStock && l.tracked && l.inventoryPolicy === "DENY").map((l) => l.id)));

  // pass 1: product + order discounts, then delivery options priced on them
  let evaluation = runDiscounts(input, null, input.deliveryMode === "SHIP" ? (input.shippingAddress?.countryCode ?? null) : null);
  let delivery = deliveryFor(input, shipRouting, stock, evaluation);
  // pass 2 (and a guarded 3rd): apply the selected shipping price for SHIPPING-class discounts
  for (let i = 0; i < 2; i++) {
    const next = runDiscounts(input, delivery.selected && delivery.selected.type !== "NONE" ? delivery.selected.price : null, delivery.selected?.type === "SHIPPING" ? (input.shippingAddress?.countryCode ?? null) : null);
    const stable = sameNetTotals(evaluation, next);
    evaluation = next;
    if (stable) break;
    delivery = deliveryFor(input, shipRouting, stock, evaluation);
  }
  const selected = delivery.selected;

  // fulfillment groups follow the chosen pickup location
  const routing =
    selected?.type === "PICK_UP" && selected.pickupLocationId
      ? routeLines({ lines: input.lines, locations: input.locations, stock, pickupLocationId: selected.pickupLocationId })
      : shipRouting;

  const shippingBeforeDiscount = selected ? selected.price : null;
  const shippingDiscount = selected ? Math.min(evaluation.totals.shippingDiscount, selected.price) : 0;
  const shipping = selected ? selected.price - shippingDiscount : null;

  const pickupLocation = selected?.type === "PICK_UP" ? input.pickupLocations.find((p) => p.id === selected.pickupLocationId) : undefined;
  const taxAddress = pickTaxAddress({
    isPickup: selected?.type === "PICK_UP",
    pickupAddress: pickupLocation?.address ? { countryCode: pickupLocation.address.countryCode, provinceCode: pickupLocation.address.provinceCode ?? null } : null,
    shippingAddress: input.shippingAddress,
    billingAddress: input.billingAddress,
    storeAddress: input.storeAddress,
  });
  const net = netTotals(evaluation);
  const tax = computeTax({
    taxesIncluded: input.taxesIncluded,
    taxShipping: input.taxShipping,
    taxExempt: input.taxExempt,
    address: taxAddress,
    rates: input.taxRates,
    overrides: input.taxOverrides,
    lines: input.lines.map((l) => ({ lineId: l.id, amount: net.get(l.id) ?? l.unitPrice * l.quantity, taxable: l.taxable, isGiftCard: l.isGiftCard, collectionIds: l.collectionIds })),
    shipping: shipping && shipping > 0 ? { amount: shipping } : null,
  });

  const lines: PricedLine[] = input.lines.map((l) => {
    const d = evaluation.lines.find((x) => x.lineId === l.id);
    const originalTotal = l.unitPrice * l.quantity;
    return {
      id: l.id,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      originalTotal,
      productDiscount: d?.productDiscount ?? 0,
      discountedTotal: d?.discountedTotal ?? originalTotal,
      orderDiscountAllocated: d?.orderDiscountAllocated ?? 0,
      available: l.purchasable && !shortIds.has(l.id),
    };
  });

  const requiresShipping = input.lines.some((l) => l.requiresShipping);
  const problems: PricingProblem[] = [];
  if (input.lines.length === 0) problems.push({ code: "EMPTY" });
  for (const l of input.lines) {
    if (!l.purchasable) problems.push({ code: "UNAVAILABLE", lineId: l.id });
    else if (shortIds.has(l.id)) problems.push({ code: "OUT_OF_STOCK", lineId: l.id });
  }
  if (requiresShipping) {
    if (input.deliveryMode === "SHIP" && delivery.result.needsAddress) problems.push({ code: "NEEDS_ADDRESS" });
    else if (input.deliveryMode === "SHIP" && delivery.result.unshippable) problems.push({ code: "UNSHIPPABLE" });
    else if (input.deliveryMode === "PICKUP" && !delivery.pickupAvailable) problems.push({ code: "NO_PICKUP_LOCATION" });
  }
  if (!selected && input.lines.length > 0 && !problems.some((p) => p.code === "NEEDS_ADDRESS" || p.code === "UNSHIPPABLE" || p.code === "NO_PICKUP_LOCATION")) problems.push({ code: "NO_DELIVERY_SELECTED" });

  const subtotal = evaluation.totals.subtotal;
  return {
    lines,
    discounts: evaluation,
    delivery: { options: delivery.options, selected, unshippable: delivery.result.unshippable, needsAddress: delivery.result.needsAddress, pickupAvailable: delivery.pickupAvailable },
    routing,
    tax: { taxLines: tax.taxLines, totalTax: tax.totalTax, taxAddedToTotal: tax.taxAddedToTotal },
    totals: {
      subtotalBeforeDiscounts: evaluation.totals.subtotalBeforeDiscounts,
      productDiscount: evaluation.totals.productDiscountTotal,
      orderDiscount: evaluation.totals.orderDiscountTotal,
      subtotal,
      shippingBeforeDiscount,
      shippingDiscount,
      shipping,
      totalTax: tax.totalTax,
      taxAddedToTotal: tax.taxAddedToTotal,
      total: subtotal + (shipping ?? 0) + tax.taxAddedToTotal,
      totalWeightGrams: sum(input.lines.map((l) => l.weightGrams * l.quantity)),
      itemCount: sum(input.lines.map((l) => l.quantity)),
      requiresShipping,
    },
    problems,
  };
}

/** Stable JSON (object keys sorted at every level) so equal snapshots hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}
