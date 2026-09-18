/**
 * Checkout pricing orchestrator — docs/PLAN.md Appendix C ("Pricing freeze") with F, G and H.
 *
 * Pure: plain data in, plain data out; no database, clock or randomness (the caller passes `now`).
 * Composes the engines in a fixed order:
 *   1. routing (Appendix D) decides where each line ships from;
 *   2. discounts (F) without a shipping price decide the PRODUCT and ORDER discounts (pass 1);
 *   3. delivery options (G) are priced on those discounted lines and the selection is revalidated;
 *   4. discounts run again with the selected shipping price so SHIPPING-class discounts apply (pass 2);
 *   5. the fulfillment groups follow the selected pickup location, and line availability follows those groups;
 *   6. tax (H) is computed on lines net of every line-level discount and on discounted shipping,
 *      using the pickup location's address for pickup orders.
 * Money is integer minor units. The result is plain JSON data (no Date, no class instances).
 *
 * Decisions where the spec is silent (what a Shopify merchant expects, written down):
 * - Pass 2 never re-decides PRODUCT/ORDER discounts. Automatic discounts are ranked by value, and a free-shipping
 *   discount is only worth something once a rate is chosen, so letting it compete in pass 2 made it silently knock
 *   out an automatic product/order discount the buyer had already seen, which changed the subtotal the rates were
 *   priced on, which changed the rate, which changed the winner again (an oscillation that could end with a capped
 *   free-shipping code applied to a rate above its `maximumShippingPrice`). So pass 2 keeps the automatic PRODUCT/ORDER
 *   discounts pass 1 applied and only adds the automatic free-shipping discounts that combine with every applied code and
 *   every applied automatic PRODUCT/ORDER discount that changed the cart (one worth nothing binds nothing); among those,
 *   the one worth most at the selected rate wins. Line results are then identical in both passes, so the delivery
 *   options priced after pass 1 are final (there is no pass-2/3 loop left to oscillate).
 * - Both passes see the same destination country (the shipping address in ship mode, none for pickup). With none in
 *   pass 2, a destination-restricted free-shipping code rejected in pass 1 was provisionally accepted and could knock
 *   out a product code on a cart with nothing to ship or an address the store does not ship to.
 * - A line is out of stock when the fulfillment groups that will actually be reserved (the pickup location's for a
 *   pickup order) are short of it, so a pickup at a store that has the stock but does not fulfil online orders works.
 *   A line only several locations can cover together is not short: routing splits it (Appendix D), and each part is
 *   reserved where its units are, so nothing is oversold. A split line is priced once, whole — where its units ship
 *   from is a fulfillment decision — but it reaches the delivery engine once per part, with its discounted total
 *   prorated over them (round down, the last part takes the remainder), so price-based rate conditions still see the
 *   cart's real total and not the line twice. A split the delivery engine cannot price at all is given up rather than
 *   paid for by the whole cart: see `shipRoutingFor`.
 */
import { canCombine, evaluateDiscounts, type DiscountCartLine, type DiscountDefinition, type DiscountEvaluation, type EnteredDiscountCode } from "./discounts";
import { canSupplyAll, indexStock, routeLines, type InventoryPolicy, type RoutedGroup, type RoutingLocation, type StockLevel, type StockMap } from "./routing";
import { destinationIsRestOfWorld, resolveDeliveryOptions, revalidateDeliveryOption, type DeliveryOption, type DeliveryProfileInput, type PickupAddress, type ShippableLineInput } from "./shipping";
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

/**
 * Where the order ships, as the discount engine needs to see it: the country, and whether that
 * country is one only the store's rest-of-world zone covers (which is what a "…and the rest of the
 * world" free-shipping discount asks about). Both are decided once for the whole pricing run.
 */
type DiscountDestination = { countryCode: string | null; isRestOfWorld: boolean };

const NO_DESTINATION: DiscountDestination = { countryCode: null, isRestOfWorld: false };

function runDiscounts(input: PricingInput, automatic: readonly DiscountDefinition[], selectedShippingPrice: number | null, destination: DiscountDestination) {
  return evaluateDiscounts({
    lines: discountLines(input.lines),
    codes: input.codes,
    automatic,
    context: {
      now: input.now,
      customerId: input.customerId,
      email: input.email,
      usedDiscountIds: input.usedDiscountIds,
      shippingCountryCode: destination.countryCode,
      shippingCountryIsRestOfWorld: destination.isRestOfWorld,
      selectedShippingPrice,
    },
  });
}

/**
 * Automatic discounts for pass 2: the PRODUCT/ORDER ones pass 1 applied, plus the automatic free-shipping discounts that
 * combine with every applied code and every applied automatic PRODUCT/ORDER discount that changed the cart. PRODUCT/ORDER
 * values do not depend on the shipping price and codes are accepted exactly as in pass 1, so pass 2 applies the same
 * PRODUCT/ORDER discounts in the same order; only the choice between free-shipping discounts uses the selected rate.
 * Not `strict`, an automatic discount pass 1 applied but that was worth nothing (a 100% code already took everything)
 * binds nothing, so it cannot win pass 1's 0-vs-0 tie and then lock out free shipping worth the whole rate; `strict`,
 * every applied automatic discount binds, which guarantees identical line results (the caller's fallback).
 */
function shippingPassAutomatic(input: PricingInput, pass1: DiscountEvaluation, strict: boolean): DiscountDefinition[] {
  const applied = pass1.applications.filter((a) => a.discountClass !== "SHIPPING");
  const appliedAutomatic = new Set(applied.filter((a) => a.type === "AUTOMATIC").map((a) => a.discountId));
  const bindingAutomatic = new Set(applied.filter((a) => a.type === "AUTOMATIC" && (strict || a.totalAllocated > 0)).map((a) => a.discountId));
  const appliedCodes = new Set(applied.filter((a) => a.type === "DISCOUNT_CODE").map((a) => a.code));
  const binding = [
    ...input.codes.flatMap((c) => (c.discount && appliedCodes.has(c.code) ? [c.discount] : [])),
    ...input.automatic.filter((d) => d.type !== "FREE_SHIPPING" && bindingAutomatic.has(d.id)),
  ];
  return input.automatic.filter((d) => (d.type === "FREE_SHIPPING" ? binding.every((x) => canCombine(x, d)) : appliedAutomatic.has(d.id)));
}

/**
 * Pass 2: discounts at the selected shipping price with the PRODUCT/ORDER results of pass 1. The strict candidate list
 * cannot change line results by construction; should a future engine change break that, pass 1 is kept (no shipping
 * discount) rather than pairing shipping priced for one cart with line totals of another.
 */
function shippingPass(input: PricingInput, pass1: DiscountEvaluation, selectedShippingPrice: number | null, destination: DiscountDestination): DiscountEvaluation {
  for (const strict of [false, true]) {
    const pass2 = runDiscounts(input, shippingPassAutomatic(input, pass1, strict), selectedShippingPrice, destination);
    if (sameLineResults(pass1, pass2)) return pass2;
  }
  return pass1;
}

/** Line totals net of product and order discounts, keyed by line id. */
function netTotals(evaluation: DiscountEvaluation) {
  return new Map(evaluation.lines.map((l) => [l.lineId, l.discountedTotal - l.orderDiscountAllocated]));
}

/** Same PRODUCT and ORDER results on every line. */
function sameLineResults(a: DiscountEvaluation, b: DiscountEvaluation) {
  return a.lines.length === b.lines.length && a.lines.every((x, i) => {
    const y = b.lines[i];
    return x.lineId === y.lineId && x.discountedTotal === y.discountedTotal && x.productDiscount === y.productDiscount && x.orderDiscountAllocated === y.orderDiscountAllocated;
  });
}

/** Lines the given fulfillment groups cannot supply although their variant does not allow overselling. */
function shortLineIds(groups: readonly RoutedGroup<PricingLine>[]) {
  return new Set(groups.flatMap((g) => g.lines.filter((l) => l.insufficientStock && l.tracked && l.inventoryPolicy === "DENY").map((l) => l.id)));
}

/**
 * The routed lines that ship, each with the money riding on its units. Routing hands a split line back once per
 * location it draws from, so a line's discounted total is shared out over its parts by quantity — rounded down, with
 * the last part taking the remainder, so the parts add up to the line to the cent. Counting the whole line for each
 * part would tell the delivery engine the cart is worth more than the buyer is paying, and a "free over $50" rate
 * would hand out free shipping on a $30 cart split in two.
 */
function shippableLines(input: PricingInput, groups: readonly RoutedGroup<PricingLine>[], net: Map<string, number>): ShippableLineInput[] {
  const left = new Map(input.lines.map((l) => [l.id, { quantity: l.quantity, total: net.get(l.id) ?? l.unitPrice * l.quantity }]));
  return groups.flatMap((g) =>
    g.lines
      .filter((l) => l.requiresShipping)
      .map((l) => {
        const rest = left.get(l.id) ?? { quantity: l.quantity, total: l.unitPrice * l.quantity };
        // the last part (or a line that was never split) takes everything still unshared
        const share = rest.quantity === l.quantity || rest.quantity <= 0 ? rest.total : Math.floor((rest.total * l.quantity) / rest.quantity);
        rest.quantity -= l.quantity;
        rest.total -= share;
        return { locationId: g.locationId, deliveryProfileId: l.deliveryProfileId, discountedTotal: share, quantity: l.quantity, weightGrams: l.weightGrams };
      }),
  );
}

function deliveryFor(input: PricingInput, groups: RoutedGroup<PricingLine>[], stock: StockMap, evaluation: DiscountEvaluation) {
  const net = netTotals(evaluation);
  const shippable = shippableLines(input, groups, net);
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

/** True when routing sent one line's units to more than one location. */
function hasSplitLine(groups: readonly RoutedGroup<PricingLine>[]): boolean {
  const seen = new Set<string>();
  for (const g of groups) {
    for (const l of g.lines) {
      if (seen.has(l.id)) return true;
      seen.add(l.id);
    }
  }
  return false;
}

/**
 * Ship-mode routing and the delivery options priced on it, with one veto.
 *
 * Splitting a line is a decision routing makes knowing nothing about delivery profiles, and a profile's
 * location groups need not list every location the store has (`createProfile` takes the locations it
 * ships from; `updateCustomProfile` can shorten that list, the general profile's included). Send a part
 * to a location the line's profile does not ship from and `ratesForPair` finds no location group, which
 * makes the WHOLE cart unshippable: the buyer is told the store does not ship to their address — for a
 * line that is merely short at one location — and every other line loses its rate too.
 *
 * So a split that costs the cart its delivery options is undone. Routed whole (`splitLines: false`) the
 * line goes back to one location carrying its shortfall flag, which is the answer this engine gave
 * before splitting existed: an actionable "out of stock" on that line instead of an untrue "we don't
 * ship there" on the cart. The veto is outcome-based on purpose — a location can also be in a group
 * whose zones miss the destination, or whose rates' conditions the split's prorated totals fail, and no
 * static check of the profiles would catch those.
 */
function shipRoutingFor(input: PricingInput, stock: StockMap, pass1: DiscountEvaluation) {
  const routing = routeLines({ lines: input.lines, locations: input.locations, stock });
  const delivery = deliveryFor(input, routing, stock, pass1);
  // only in ship mode: a pickup cart is offered the pickup options either way, and its own routing is
  // recomputed at the chosen counter, so an empty shipping rate set says nothing about it
  if (input.deliveryMode !== "SHIP" || !delivery.result.unshippable || !hasSplitLine(routing)) return { routing, delivery };
  const whole = routeLines({ lines: input.lines, locations: input.locations, stock, splitLines: false });
  const wholeDelivery = deliveryFor(input, whole, stock, pass1);
  return wholeDelivery.result.unshippable ? { routing, delivery } : { routing: whole, delivery: wholeDelivery };
}

export function priceCart(input: PricingInput): PricingResult {
  const stock = indexStock(input.stock);
  // the same destination for both passes, so a destination-restricted code gets the same verdict in each.
  // "Rest of world" is whatever the delivery engine means by it — the address matched the store's
  // catch-all zone rather than one that names its country — so it is read off the same zones that
  // price the rates, not re-derived from a country list.
  const shipTo = input.deliveryMode === "SHIP" && input.shippingAddress ? { countryCode: input.shippingAddress.countryCode, provinceCode: input.shippingAddress.provinceCode } : null;
  const destination: DiscountDestination = shipTo ? { countryCode: shipTo.countryCode, isRestOfWorld: destinationIsRestOfWorld(input.profiles, shipTo) } : NO_DESTINATION;

  // pass 1: PRODUCT + ORDER discounts decide the cart; delivery options are priced on them
  const pass1 = runDiscounts(input, input.automatic, null, destination);
  const { routing: shipRouting, delivery } = shipRoutingFor(input, stock, pass1);
  const selected = delivery.selected;

  // pass 2: the selected price for SHIPPING-class discounts, with the pass-1 PRODUCT/ORDER results kept as they are
  const evaluation = shippingPass(input, pass1, selected && selected.type !== "NONE" ? selected.price : null, destination);

  // fulfillment groups follow the chosen pickup location, and so does what counts as out of stock
  const routing =
    selected?.type === "PICK_UP" && selected.pickupLocationId
      ? routeLines({ lines: input.lines, locations: input.locations, stock, pickupLocationId: selected.pickupLocationId })
      : shipRouting;
  const shortIds = shortLineIds(routing);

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

  const byLine = new Map(evaluation.lines.map((x) => [x.lineId, x]));
  const lines: PricedLine[] = input.lines.map((l) => {
    const d = byLine.get(l.id);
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

/**
 * Stable JSON (object keys sorted at every level) so equal snapshots hash equally. Otherwise it follows JSON.stringify:
 * undefined properties are dropped and a value's own `toJSON` is used (a Date becomes its ISO string, a Decimal its
 * string), so the hash always describes the JSON that is stored, never a class instance's internal fields.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value, ""));
}

function hasToJSON(value: unknown): value is { toJSON: (key: string) => unknown } {
  return value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function";
}

function sortKeys(value: unknown, key: string): unknown {
  // like JSON.stringify, toJSON is called once per value and its result is serialised as is (never called again)
  const v = hasToJSON(value) ? value.toJSON(key) : value;
  if (Array.isArray(v)) return v.map((x, i) => sortKeys(x, String(i)));
  if (v !== null && typeof v === "object") {
    const obj = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .filter((k) => obj[k] !== undefined)
        .map((k) => [k, sortKeys(obj[k], k)]),
    );
  }
  return v;
}
