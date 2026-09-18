import { formatMoney } from "@/lib/money";
import type { DiscountKind } from "@/lib/schemas/discount";
import { countryName } from "./countries";

/**
 * Plain-language description of a discount ("20% off 2 collections • Minimum purchase of $50.00").
 * Pure and deterministic so the list (server) and the editor summary (client) agree.
 */

type ItemsSummary = { type: "ALL" | "PRODUCTS" | "COLLECTIONS"; products: number; collections: number };

export type SummaryInput = {
  kind: DiscountKind;
  valueType: "PERCENTAGE" | "FIXED_AMOUNT";
  percentageBps: number | null;
  amount: number | null;
  appliesOnEachItem: boolean;
  gets: ItemsSummary;
  getsQuantity: number | null;
  buys: ItemsSummary | null;
  buysValueType: "QUANTITY" | "PURCHASE_AMOUNT";
  buysQuantity: number | null;
  buysAmount: number | null;
  usesPerOrderLimit: number | null;
  minimumRequirementType: "NONE" | "SUBTOTAL" | "QUANTITY";
  minimumSubtotal: number | null;
  minimumQuantity: number | null;
  customerSelectionType: "ALL" | "CUSTOMERS";
  customers: number;
  usageLimit: number | null;
  appliesOncePerCustomer: boolean;
  destinationSelectionType: "ALL" | "COUNTRIES";
  countries: string[];
  /** the named countries *and* the store's rest-of-world zone (only ever true for selected countries) */
  includeRestOfWorld: boolean;
  maximumShippingPrice: number | null;
  combinesWithProductDiscounts: boolean;
  combinesWithOrderDiscounts: boolean;
  combinesWithShippingDiscounts: boolean;
};

export const CLASS_LABELS: Record<DiscountKind, string> = {
  AMOUNT_OFF_PRODUCTS: "Product discount",
  AMOUNT_OFF_ORDER: "Order discount",
  BUY_X_GET_Y: "Product discount",
  FREE_SHIPPING: "Shipping discount",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatPercent(bps: number) {
  return `${Number((bps / 100).toFixed(2))}%`;
}

function itemsPhrase(items: ItemsSummary) {
  if (items.type === "ALL") return "all products";
  if (items.type === "PRODUCTS") return items.products ? plural(items.products, "product") : "specific products";
  return items.collections ? plural(items.collections, "collection") : "specific collections";
}

function valueLines(d: SummaryInput, currency: string): string[] {
  const money = (n: number) => formatMoney(n, currency);
  switch (d.kind) {
    case "AMOUNT_OFF_ORDER": {
      const v = d.valueType === "PERCENTAGE" ? (d.percentageBps ? formatPercent(d.percentageBps) : null) : d.amount ? money(d.amount) : null;
      return v ? [`${v} off entire order`] : [];
    }
    case "AMOUNT_OFF_PRODUCTS": {
      const target = itemsPhrase(d.gets);
      if (d.valueType === "PERCENTAGE") return d.percentageBps ? [`${formatPercent(d.percentageBps)} off ${target}`] : [];
      if (!d.amount) return [];
      if (!d.appliesOnEachItem) return [`${money(d.amount)} off ${target}, once per order`];
      return [d.gets.type === "ALL" ? `${money(d.amount)} off each item` : `${money(d.amount)} off each item in ${target}`];
    }
    case "BUY_X_GET_Y": {
      const buysFrom = d.buys ? itemsPhrase(d.buys) : "specific products";
      const buys =
        d.buysValueType === "PURCHASE_AMOUNT"
          ? d.buysAmount
            ? `Spend ${money(d.buysAmount)} on ${buysFrom}`
            : null
          : d.buysQuantity
            ? `Buy ${plural(d.buysQuantity, "item")} from ${buysFrom}`
            : null;
      const at = d.percentageBps === 10000 ? "free" : d.percentageBps ? `at ${formatPercent(d.percentageBps)} off` : d.amount ? `at ${money(d.amount)} off each` : null;
      const gets = d.getsQuantity && at ? `get ${plural(d.getsQuantity, "item")} from ${itemsPhrase(d.gets)} ${at}` : null;
      const lines: string[] = [];
      if (buys && gets) lines.push(`${buys}, ${gets}`);
      else if (buys) lines.push(buys);
      else if (gets) lines.push(gets.charAt(0).toUpperCase() + gets.slice(1));
      if (d.usesPerOrderLimit) lines.push(`Maximum ${plural(d.usesPerOrderLimit, "use")} per order`);
      return lines;
    }
    case "FREE_SHIPPING": {
      const where =
        d.destinationSelectionType === "ALL"
          ? "all countries"
          : d.countries.length === 1
            ? countryName(d.countries[0])
            : d.countries.length
              ? plural(d.countries.length, "country", "countries")
              : "selected countries";
      // A discount that also covers the rest of the world reaches destinations this line does not
      // name, so the line has to say so — otherwise the only place in the whole admin that mentions
      // it is the checkbox itself, and the summary quietly understates what the merchant just made.
      const lines = [`Free shipping to ${where}${d.destinationSelectionType === "COUNTRIES" && d.includeRestOfWorld ? " and the rest of the world" : ""}`];
      // rates over the cap are excluded, so a rate equal to it still ships free
      if (d.maximumShippingPrice != null) lines.push(`Applies to shipping rates up to ${money(d.maximumShippingPrice)}`);
      return lines;
    }
  }
}

function minimumLine(d: SummaryInput, currency: string) {
  if (d.kind === "BUY_X_GET_Y") return null;
  if (d.minimumRequirementType === "SUBTOTAL") return d.minimumSubtotal ? `Minimum purchase of ${formatMoney(d.minimumSubtotal, currency)}` : null;
  if (d.minimumRequirementType === "QUANTITY") return d.minimumQuantity ? `Minimum purchase of ${plural(d.minimumQuantity, "item")}` : null;
  return "No minimum purchase requirement";
}

function usageLine(d: SummaryInput) {
  if (d.usageLimit && d.appliesOncePerCustomer) return `Limit of ${plural(d.usageLimit, "use")}, one per customer`;
  if (d.usageLimit) return `Limit of ${plural(d.usageLimit, "use")}`;
  if (d.appliesOncePerCustomer) return "One use per customer";
  return null;
}

function combinationsLine(d: SummaryInput) {
  const list = [d.combinesWithProductDiscounts && "product", d.combinesWithOrderDiscounts && "order", d.combinesWithShippingDiscounts && "shipping"].filter(Boolean) as string[];
  if (list.length === 0) return "Can’t combine with other discounts";
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return `Combines with ${joined} discounts`;
}

/** Every detail line, for the editor's Summary card. */
export function describeDiscount(d: SummaryInput, currency: string): string[] {
  return [
    ...valueLines(d, currency),
    minimumLine(d, currency),
    d.customerSelectionType === "CUSTOMERS" ? `For ${plural(d.customers, "customer")}` : "All customers",
    usageLine(d) ?? "No usage limits",
    combinationsLine(d),
  ].filter((l): l is string => Boolean(l));
}

/** The notable lines only, joined for the discounts list. */
export function compactSummary(d: SummaryInput, currency: string) {
  const minimum = minimumLine(d, currency);
  return [
    ...valueLines(d, currency),
    minimum && d.minimumRequirementType !== "NONE" ? minimum : null,
    d.customerSelectionType === "CUSTOMERS" ? `For ${plural(d.customers, "customer")}` : null,
    usageLine(d),
  ]
    .filter(Boolean)
    .join(" • ");
}
