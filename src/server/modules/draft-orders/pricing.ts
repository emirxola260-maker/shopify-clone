/**
 * Draft order pricing. Pure (no I/O, no clock) and free of server-only imports so the admin
 * editor can show live totals with exactly the arithmetic the service stores and completes with.
 *
 * - The order-level "applied discount" is a MANUAL, ORDER-class discount allocated ACROSS all
 *   lines in proportion to their totals (largest remainder, so the parts add up exactly).
 *   PERCENTAGE values are basis points (1000 = 10%), FIXED_AMOUNT values are minor units and
 *   never exceed the line items total.
 * - Tax runs on each line net of its discount allocation, and on the custom shipping line when the
 *   store taxes shipping. Destination: the shipping address, else the store address.
 * - Totals follow placeOrder: total = subtotal after discounts + shipping (+ tax unless included).
 */
import { applyBps, splitProportionally } from "@/lib/money";
import { aggregateTaxLines, computeTax, pickTaxAddress, type AggregatedTaxLine, type ComputedTaxLine, type TaxAddress, type TaxOverrideInput, type TaxRateInput } from "@/lib/commerce/tax";

export type DraftDiscountValueType = "PERCENTAGE" | "FIXED_AMOUNT";

export type DraftAppliedDiscount = {
  title: string | null;
  valueType: DraftDiscountValueType;
  /** PERCENTAGE: basis points (1000 = 10%); FIXED_AMOUNT: minor units */
  value: number;
};

export type DraftShipping = { title: string; price: number };

export type DraftTaxContext = {
  taxesIncluded: boolean;
  taxShipping: boolean;
  rates: TaxRateInput[];
  overrides: TaxOverrideInput[];
  storeAddress: TaxAddress | null;
};

export type DraftPricingLineInput = {
  key: string;
  unitPrice: number;
  quantity: number;
  taxable: boolean;
  isGiftCard?: boolean;
  collectionIds: readonly string[];
};

export type DraftPricedLine = {
  key: string;
  /** unitPrice × quantity */
  total: number;
  /** share of the order-level discount */
  discount: number;
};

export type DraftPricing = {
  lines: DraftPricedLine[];
  itemCount: number;
  /** sum of line totals before the order discount (Shopify's "Subtotal") */
  lineItemsTotal: number;
  discountAmount: number;
  /** line items total after the order discount (the order's subtotalPrice) */
  subtotalPrice: number;
  shippingPrice: number;
  taxLines: ComputedTaxLine[];
  taxSummary: AggregatedTaxLine[];
  totalTax: number;
  taxesIncluded: boolean;
  totalPrice: number;
};

/** Amount the order-level discount takes off `lineItemsTotal`. */
export function draftDiscountAmount(lineItemsTotal: number, discount: DraftAppliedDiscount | null): number {
  if (!discount || lineItemsTotal <= 0 || discount.value <= 0) return 0;
  if (discount.valueType === "PERCENTAGE") return Math.min(lineItemsTotal, applyBps(lineItemsTotal, Math.min(discount.value, 10_000)));
  return Math.min(lineItemsTotal, discount.value);
}

export function priceDraft(input: {
  lines: readonly DraftPricingLineInput[];
  discount: DraftAppliedDiscount | null;
  shipping: DraftShipping | null;
  taxExempt: boolean;
  shippingAddress: TaxAddress | null;
  tax: DraftTaxContext;
}): DraftPricing {
  const totals = input.lines.map((l) => l.unitPrice * l.quantity);
  const lineItemsTotal = totals.reduce((a, b) => a + b, 0);
  const discountAmount = draftDiscountAmount(lineItemsTotal, input.discount);
  const shares = discountAmount > 0 ? splitProportionally(discountAmount, totals) : totals.map(() => 0);
  const lines = input.lines.map((l, i) => ({ key: l.key, total: totals[i], discount: shares[i] }));
  const shippingPrice = input.shipping ? input.shipping.price : 0;

  const address = pickTaxAddress({ isPickup: false, pickupAddress: null, shippingAddress: input.shippingAddress, billingAddress: null, storeAddress: input.tax.storeAddress });
  const tax = computeTax({
    taxesIncluded: input.tax.taxesIncluded,
    taxShipping: input.tax.taxShipping,
    taxExempt: input.taxExempt,
    address,
    rates: input.tax.rates,
    overrides: input.tax.overrides,
    lines: input.lines.map((l, i) => ({ lineId: l.key, amount: totals[i] - shares[i], taxable: l.taxable, isGiftCard: l.isGiftCard ?? false, collectionIds: l.collectionIds })),
    shipping: input.shipping ? { amount: shippingPrice } : null,
  });

  const subtotalPrice = lineItemsTotal - discountAmount;
  return {
    lines,
    itemCount: input.lines.reduce((a, l) => a + l.quantity, 0),
    lineItemsTotal,
    discountAmount,
    subtotalPrice,
    shippingPrice,
    taxLines: tax.taxLines,
    taxSummary: aggregateTaxLines(tax.taxLines).filter((t) => t.price > 0),
    totalTax: tax.totalTax,
    taxesIncluded: tax.taxesIncluded,
    totalPrice: subtotalPrice + shippingPrice + tax.taxAddedToTotal,
  };
}

/** "10%" / "$5.00" style label for the discount value (percent from basis points). */
export function percentFromBps(bps: number) {
  return Math.round(bps) / 100;
}
