import type { DiscountInput, DiscountKind } from "@/lib/schemas/discount";
import type { SummaryInput } from "./summary";

/**
 * Editor state for the discount form. Dates travel as ISO strings (JSON-safe for
 * dirty tracking); a few UI-only switches ("Set end date", "Limit uses"...) live next
 * to the input and are folded back into a DiscountInput payload by `toPayload`.
 */
export type DiscountFormInput = Omit<DiscountInput, "startsAt" | "endsAt"> & { startsAt: string; endsAt: string | null };

export type BxgyValue = "PERCENTAGE" | "AMOUNT" | "FREE";

export type FormState = DiscountFormInput & {
  bxgyValue: BxgyValue;
  hasEndDate: boolean;
  limitTotal: boolean;
  limitPerOrder: boolean;
  excludeRates: boolean;
};

type Items = DiscountInput["customerGets"];

const NO_ITEMS = (type: Items["type"]): Items => ({ type, productIds: [], collectionIds: [] });

export function blankDiscount(kind: DiscountKind, startsAt: string): DiscountFormInput {
  const bxgy = kind === "BUY_X_GET_Y";
  return {
    kind,
    method: "CODE",
    code: "",
    title: "",
    valueType: "PERCENTAGE",
    percentageBps: null,
    amount: null,
    appliesOnEachItem: kind === "AMOUNT_OFF_PRODUCTS",
    customerGets: NO_ITEMS(bxgy ? "PRODUCTS" : kind === "AMOUNT_OFF_PRODUCTS" ? "COLLECTIONS" : "ALL"),
    customerGetsQuantity: null,
    customerBuys: bxgy ? NO_ITEMS("PRODUCTS") : null,
    customerBuysValueType: "QUANTITY",
    customerBuysQuantity: null,
    customerBuysAmount: null,
    usesPerOrderLimit: null,
    minimumRequirementType: "NONE",
    minimumSubtotal: null,
    minimumQuantity: null,
    customerSelectionType: "ALL",
    customerIds: [],
    combinesWithProductDiscounts: false,
    combinesWithOrderDiscounts: false,
    combinesWithShippingDiscounts: false,
    usageLimit: null,
    appliesOncePerCustomer: false,
    destinationSelectionType: "ALL",
    destinationCountryCodes: [],
    includeRestOfWorld: false,
    maximumShippingPrice: null,
    startsAt,
    endsAt: null,
  };
}

export function serializeInput(input: DiscountInput): DiscountFormInput {
  return { ...input, startsAt: input.startsAt.toISOString(), endsAt: input.endsAt ? input.endsAt.toISOString() : null };
}

export function toFormState(input: DiscountFormInput): FormState {
  return {
    ...input,
    customerBuys: input.kind === "BUY_X_GET_Y" ? (input.customerBuys ?? NO_ITEMS("PRODUCTS")) : input.customerBuys,
    bxgyValue: input.kind !== "BUY_X_GET_Y" ? "PERCENTAGE" : input.amount ? "AMOUNT" : input.percentageBps === 10000 ? "FREE" : "PERCENTAGE",
    hasEndDate: input.endsAt != null,
    limitTotal: input.usageLimit != null,
    limitPerOrder: input.usesPerOrderLimit != null,
    excludeRates: input.maximumShippingPrice != null,
  };
}

const positive = (n: number | null) => (n != null && n > 0 ? n : null);

const onlySelected = (sel: Items): Items => ({
  type: sel.type,
  productIds: sel.type === "PRODUCTS" ? sel.productIds : [],
  collectionIds: sel.type === "COLLECTIONS" ? sel.collectionIds : [],
});

/**
 * Fold the editor state into the payload the server validates with discountInputSchema.
 * Fields hidden for the current kind are reset so they can't fail validation, and the
 * UI-only switches produce their own "enabled but empty" errors.
 */
export function toPayload(f: FormState): { payload: DiscountFormInput; errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const err = (key: string, message: string) => void (errors[key] ??= []).push(message);
  const { bxgyValue, hasEndDate, limitTotal, limitPerOrder, excludeRates, ...rest } = f;
  const bxgy = f.kind === "BUY_X_GET_Y";
  const shipping = f.kind === "FREE_SHIPPING";
  const productsKind = f.kind === "AMOUNT_OFF_PRODUCTS";
  const p: DiscountFormInput = { ...rest, code: f.method === "CODE" ? f.code.trim() : "", title: f.title.trim() };

  // value
  if (bxgy) {
    p.valueType = bxgyValue === "AMOUNT" ? "FIXED_AMOUNT" : "PERCENTAGE";
    p.percentageBps = bxgyValue === "FREE" ? 10000 : bxgyValue === "PERCENTAGE" ? positive(f.percentageBps) : null;
    p.amount = bxgyValue === "AMOUNT" ? positive(f.amount) : null;
    p.appliesOnEachItem = false;
  } else if (shipping) {
    p.valueType = "PERCENTAGE";
    p.percentageBps = null;
    p.amount = null;
    p.appliesOnEachItem = false;
  } else {
    p.percentageBps = f.valueType === "PERCENTAGE" ? positive(f.percentageBps) : null;
    p.amount = f.valueType === "FIXED_AMOUNT" ? positive(f.amount) : null;
    p.appliesOnEachItem = productsKind && f.valueType === "FIXED_AMOUNT" ? f.appliesOnEachItem : false;
  }
  if (p.percentageBps != null && p.percentageBps > 10000) err("percentageBps", "Percentage can’t be more than 100%");

  // items
  p.customerGets = productsKind || bxgy ? onlySelected(f.customerGets) : NO_ITEMS("ALL");
  p.customerBuys = bxgy ? onlySelected(f.customerBuys ?? NO_ITEMS("PRODUCTS")) : null;
  p.customerGetsQuantity = bxgy ? positive(f.customerGetsQuantity) : null;
  p.customerBuysValueType = bxgy ? f.customerBuysValueType : "QUANTITY";
  p.customerBuysQuantity = bxgy && f.customerBuysValueType === "QUANTITY" ? positive(f.customerBuysQuantity) : null;
  p.customerBuysAmount = bxgy && f.customerBuysValueType === "PURCHASE_AMOUNT" ? positive(f.customerBuysAmount) : null;
  p.usesPerOrderLimit = bxgy && limitPerOrder ? positive(f.usesPerOrderLimit) : null;
  if (bxgy && limitPerOrder && !p.usesPerOrderLimit) err("usesPerOrderLimit", "Enter a maximum number of uses per order");

  // minimum requirement (not offered for Buy X get Y)
  p.minimumRequirementType = bxgy ? "NONE" : f.minimumRequirementType;
  p.minimumSubtotal = p.minimumRequirementType === "SUBTOTAL" ? positive(f.minimumSubtotal) : null;
  p.minimumQuantity = p.minimumRequirementType === "QUANTITY" ? positive(f.minimumQuantity) : null;

  // eligibility and limits
  p.customerIds = f.customerSelectionType === "CUSTOMERS" ? f.customerIds : [];
  p.usageLimit = f.method === "CODE" && limitTotal ? positive(f.usageLimit) : null;
  if (f.method === "CODE" && limitTotal && !p.usageLimit) err("usageLimit", "Enter a usage limit");

  // shipping
  p.destinationSelectionType = shipping ? f.destinationSelectionType : "ALL";
  p.destinationCountryCodes = shipping && f.destinationSelectionType === "COUNTRIES" ? f.destinationCountryCodes : [];
  // the checkbox only exists under "Selected countries": everywhere else there is no rest to include
  p.includeRestOfWorld = shipping && f.destinationSelectionType === "COUNTRIES" ? f.includeRestOfWorld : false;
  p.maximumShippingPrice = shipping && excludeRates ? f.maximumShippingPrice : null;
  if (shipping && excludeRates && f.maximumShippingPrice == null) err("maximumShippingPrice", "Enter a maximum shipping rate");

  // dates
  if (!f.startsAt) err("startsAt", "Enter a start date");
  p.endsAt = hasEndDate ? f.endsAt : null;
  if (hasEndDate && !f.endsAt) err("endsAt", "Enter an end date");

  return { payload: p, errors };
}

/** Summary shape for the live Summary card. */
export function summaryOf(f: FormState): SummaryInput {
  const { payload: p } = toPayload(f);
  const items = (sel: Items) => ({ type: sel.type, products: sel.productIds.length, collections: sel.collectionIds.length });
  return {
    kind: p.kind,
    valueType: p.valueType,
    percentageBps: p.percentageBps,
    amount: p.amount,
    appliesOnEachItem: p.appliesOnEachItem,
    gets: items(p.customerGets),
    getsQuantity: p.customerGetsQuantity,
    buys: p.customerBuys ? items(p.customerBuys) : null,
    buysValueType: p.customerBuysValueType,
    buysQuantity: p.customerBuysQuantity,
    buysAmount: p.customerBuysAmount,
    usesPerOrderLimit: p.usesPerOrderLimit,
    minimumRequirementType: p.minimumRequirementType,
    minimumSubtotal: p.minimumSubtotal,
    minimumQuantity: p.minimumQuantity,
    customerSelectionType: p.customerSelectionType,
    customers: p.customerIds.length,
    usageLimit: p.usageLimit,
    appliesOncePerCustomer: p.appliesOncePerCustomer,
    destinationSelectionType: p.destinationSelectionType,
    countries: p.destinationCountryCodes,
    includeRestOfWorld: p.includeRestOfWorld,
    maximumShippingPrice: p.maximumShippingPrice,
    combinesWithProductDiscounts: p.combinesWithProductDiscounts,
    combinesWithOrderDiscounts: p.combinesWithOrderDiscounts,
    combinesWithShippingDiscounts: p.combinesWithShippingDiscounts,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO instant → "YYYY-MM-DDTHH:mm" in the browser's time zone (for datetime-local). */
export function isoToLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "YYYY-MM-DDTHH:mm" (browser local time) → ISO instant. */
export function localInputToIso(value: string) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Random 12-character code without look-alike characters (0/O, 1/I). Call from event handlers only. */
export function randomCode(length = 12) {
  const bytes = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(bytes, (n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join("");
}
