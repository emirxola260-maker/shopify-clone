import * as z from "zod";

/**
 * Admin discount form (Shopify's four discount types):
 *  - AMOUNT_OFF_PRODUCTS  → type BASIC, class PRODUCT
 *  - AMOUNT_OFF_ORDER     → type BASIC, class ORDER
 *  - BUY_X_GET_Y          → type BXGY,  class PRODUCT
 *  - FREE_SHIPPING        → type FREE_SHIPPING, class SHIPPING
 * Money is minor units; percentages are basis points (10000 = 100%).
 */
export const DISCOUNT_KINDS = ["AMOUNT_OFF_PRODUCTS", "AMOUNT_OFF_ORDER", "BUY_X_GET_Y", "FREE_SHIPPING"] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

const itemsSchema = z.object({
  type: z.enum(["ALL", "PRODUCTS", "COLLECTIONS"]),
  productIds: z.array(z.string()).max(500).default([]),
  collectionIds: z.array(z.string()).max(500).default([]),
});

export const discountInputSchema = z
  .object({
    kind: z.enum(DISCOUNT_KINDS),
    method: z.enum(["CODE", "AUTOMATIC"]),
    code: z
      .string()
      .trim()
      .max(255)
      .regex(/^[A-Za-z0-9_-]*$/, "Codes can use letters, numbers, dashes and underscores")
      .default(""),
    title: z.string().trim().max(255).default(""),
    valueType: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]).default("PERCENTAGE"),
    percentageBps: z.number().int().min(1).max(10000).nullable().default(null),
    amount: z.number().int().min(1).nullable().default(null),
    appliesOnEachItem: z.boolean().default(false),
    customerGets: itemsSchema.default({ type: "ALL", productIds: [], collectionIds: [] }),
    customerGetsQuantity: z.number().int().min(1).max(1000).nullable().default(null),
    customerBuys: itemsSchema.nullable().default(null),
    customerBuysValueType: z.enum(["QUANTITY", "PURCHASE_AMOUNT"]).default("QUANTITY"),
    customerBuysQuantity: z.number().int().min(1).max(1000).nullable().default(null),
    customerBuysAmount: z.number().int().min(1).nullable().default(null),
    usesPerOrderLimit: z.number().int().min(1).max(1000).nullable().default(null),
    minimumRequirementType: z.enum(["NONE", "SUBTOTAL", "QUANTITY"]).default("NONE"),
    minimumSubtotal: z.number().int().min(1).nullable().default(null),
    minimumQuantity: z.number().int().min(1).nullable().default(null),
    customerSelectionType: z.enum(["ALL", "CUSTOMERS"]).default("ALL"),
    customerIds: z.array(z.string()).max(1000).default([]),
    combinesWithProductDiscounts: z.boolean().default(false),
    combinesWithOrderDiscounts: z.boolean().default(false),
    combinesWithShippingDiscounts: z.boolean().default(false),
    usageLimit: z.number().int().min(1).nullable().default(null),
    appliesOncePerCustomer: z.boolean().default(false),
    destinationSelectionType: z.enum(["ALL", "COUNTRIES"]).default("ALL"),
    destinationCountryCodes: z.array(z.string().trim().length(2).toUpperCase()).max(250).default([]),
    /** Also ship free to every country only the store's rest-of-world zone covers. */
    includeRestOfWorld: z.boolean().default(false),
    maximumShippingPrice: z.number().int().min(0).nullable().default(null),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date().nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.method === "CODE" && !v.code) ctx.addIssue({ code: "custom", path: ["code"], message: "Enter a discount code" });
    if (v.method === "AUTOMATIC" && !v.title) ctx.addIssue({ code: "custom", path: ["title"], message: "Give the automatic discount a title" });
    if (v.kind === "AMOUNT_OFF_PRODUCTS" || v.kind === "AMOUNT_OFF_ORDER") {
      if (v.valueType === "PERCENTAGE" && !v.percentageBps) ctx.addIssue({ code: "custom", path: ["percentageBps"], message: "Enter a percentage" });
      if (v.valueType === "FIXED_AMOUNT" && !v.amount) ctx.addIssue({ code: "custom", path: ["amount"], message: "Enter an amount" });
    }
    if (v.kind === "AMOUNT_OFF_PRODUCTS" && v.customerGets.type !== "ALL" && v.customerGets.productIds.length + v.customerGets.collectionIds.length === 0)
      ctx.addIssue({ code: "custom", path: ["customerGets"], message: "Select products or collections" });
    if (v.kind === "BUY_X_GET_Y") {
      if (!v.customerBuys || v.customerBuys.type === "ALL" || v.customerBuys.productIds.length + v.customerBuys.collectionIds.length === 0)
        ctx.addIssue({ code: "custom", path: ["customerBuys"], message: "Select what customers buy" });
      if (v.customerGets.type === "ALL" || v.customerGets.productIds.length + v.customerGets.collectionIds.length === 0)
        ctx.addIssue({ code: "custom", path: ["customerGets"], message: "Select what customers get" });
      if (v.customerBuysValueType === "QUANTITY" && !v.customerBuysQuantity) ctx.addIssue({ code: "custom", path: ["customerBuysQuantity"], message: "Enter a quantity" });
      if (v.customerBuysValueType === "PURCHASE_AMOUNT" && !v.customerBuysAmount) ctx.addIssue({ code: "custom", path: ["customerBuysAmount"], message: "Enter an amount" });
      if (!v.customerGetsQuantity) ctx.addIssue({ code: "custom", path: ["customerGetsQuantity"], message: "Enter a quantity" });
      if (!v.percentageBps && !v.amount) ctx.addIssue({ code: "custom", path: ["percentageBps"], message: "Choose the discounted value" });
    }
    if (v.minimumRequirementType === "SUBTOTAL" && !v.minimumSubtotal) ctx.addIssue({ code: "custom", path: ["minimumSubtotal"], message: "Enter a minimum amount" });
    if (v.minimumRequirementType === "QUANTITY" && !v.minimumQuantity) ctx.addIssue({ code: "custom", path: ["minimumQuantity"], message: "Enter a minimum quantity" });
    if (v.customerSelectionType === "CUSTOMERS" && v.customerIds.length === 0) ctx.addIssue({ code: "custom", path: ["customerIds"], message: "Select customers" });
    if (v.destinationSelectionType === "COUNTRIES" && v.destinationCountryCodes.length === 0) ctx.addIssue({ code: "custom", path: ["destinationCountryCodes"], message: "Select countries" });
    // "the rest of the world" only means something for free shipping to a list of countries: with
    // ALL countries there is no rest, and the other kinds never look at the destination. The form
    // hides the checkbox there, so a payload that still carries it is normalised rather than
    // rejected — the same shape saveDiscount stores.
    if (v.kind !== "FREE_SHIPPING" || v.destinationSelectionType !== "COUNTRIES") v.includeRestOfWorld = false;
    if (v.endsAt && v.endsAt <= v.startsAt) ctx.addIssue({ code: "custom", path: ["endsAt"], message: "End date must be after the start date" });
  });

export type DiscountInput = z.infer<typeof discountInputSchema>;

export const KIND_LABELS: Record<DiscountKind, string> = {
  AMOUNT_OFF_PRODUCTS: "Amount off products",
  AMOUNT_OFF_ORDER: "Amount off order",
  BUY_X_GET_Y: "Buy X get Y",
  FREE_SHIPPING: "Free shipping",
};

export function kindOf(d: { type: string; discountClass: string }): DiscountKind {
  if (d.type === "BXGY") return "BUY_X_GET_Y";
  if (d.type === "FREE_SHIPPING") return "FREE_SHIPPING";
  return d.discountClass === "ORDER" ? "AMOUNT_OFF_ORDER" : "AMOUNT_OFF_PRODUCTS";
}

export type DiscountStatus = "ACTIVE" | "SCHEDULED" | "EXPIRED";
export function discountStatus(d: { startsAt: Date; endsAt: Date | null }, now: Date): DiscountStatus {
  if (d.startsAt > now) return "SCHEDULED";
  if (d.endsAt && d.endsAt <= now) return "EXPIRED";
  return "ACTIVE";
}

export const normalizeCode = (code: string) => code.trim().toUpperCase();
