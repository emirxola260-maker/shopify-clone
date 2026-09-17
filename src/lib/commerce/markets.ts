/**
 * Markets (docs/PLAN.md A.16). Pure module: no database, no clock, no request.
 *
 * A market is two things: a price adjustment in basis points, applied to every variant price in
 * the store's own currency, and — optionally — a display currency with a rate the merchant typed.
 * Only the first is money. The buyer is always charged `shopCurrency`, so:
 *
 *   base price ──marketPrice(bps)──▶ market money ──presentAmount(rate)──▶ what the page prints
 *                                     ▲ everything the server stores, charges and refunds
 *
 * Every amount is an integer in the currency's minor unit. The conversion is done in BigInt and
 * rounded half up once, so a price never drifts by a unit depending on where it was converted.
 */
import { formatMoney, minorUnitDigits } from "@/lib/money";

/** Adjustments a merchant may set: −90% (nine tenths off) to +100% (double). */
export const MIN_PRICE_ADJUSTMENT_BPS = -9000;
export const MAX_PRICE_ADJUSTMENT_BPS = 10_000;

/** A market as the router sees it: which countries it owns, and how it prices them. */
export type RoutableMarket = {
  id: string;
  name: string;
  status: "ACTIVE" | "DRAFT";
  isPrimary: boolean;
  priceAdjustmentBps: number;
  /** display only; null means "the store currency, converted by nothing" */
  currencyCode: string | null;
  /** display-currency units per 1 store-currency unit, as a decimal string ("1.085") */
  displayRate: string | null;
  countryCodes: string[];
};

/**
 * What a request is priced and printed in. Serializable on purpose: it travels from the storefront
 * context into the client provider, and from the checkout into the API's answers.
 */
export type MarketPricing = {
  /** null only for a store that has no Market rows at all (a fresh test store) */
  id: string | null;
  name: string;
  priceAdjustmentBps: number;
  /** the currency every stored amount, every charge and every refund is in */
  shopCurrency: string;
  /** what the storefront prints, when it differs from the store's own currency */
  displayCurrency: string | null;
  displayRate: string | null;
};

/** The columns an `Order` keeps about the market it was placed in. */
export type OrderMarketColumns = {
  marketId: string | null;
  marketPriceAdjustmentBps: number;
  presentmentCurrencyCode: string | null;
  /** a Prisma Decimal on the row; serialised as a string, never a float */
  presentmentExchangeRate: { toString(): string } | null;
};

/**
 * What an order remembers about its market, in the vocabulary `storefrontMarketInfo` already uses,
 * so one shape covers the Storefront API, the Admin API and a webhook payload.
 *
 * Read-only and display-only: every amount on the order is in its `currencyCode`, which is what was
 * charged, and the presentment pair is only what the storefront printed for the buyer. An
 * integrator reconciling a line against the catalogue price needs `priceAdjustmentBps` — it is
 * baked into every unit price on the order, and nothing else on the wire names it.
 */
export function orderMarketInfo(row: OrderMarketColumns) {
  return {
    id: row.marketId,
    priceAdjustmentBps: row.marketPriceAdjustmentBps,
    presentmentCurrencyCode: row.presentmentCurrencyCode,
    presentmentExchangeRate: row.presentmentExchangeRate?.toString() ?? null,
  };
}

/** The market a store with no rows is in: the store's own prices, in its own currency. */
export function baseMarket(shopCurrency: string): MarketPricing {
  return { id: null, name: "Primary market", priceAdjustmentBps: 0, shopCurrency, displayCurrency: null, displayRate: null };
}

/** A routable row as the render and checkout paths want it. */
export function marketPricing(market: RoutableMarket | null, shopCurrency: string): MarketPricing {
  if (!market) return baseMarket(shopCurrency);
  const converts = Boolean(market.currencyCode) && Boolean(market.displayRate) && market.currencyCode !== shopCurrency;
  return {
    id: market.id,
    name: market.name,
    priceAdjustmentBps: market.priceAdjustmentBps,
    shopCurrency,
    displayCurrency: converts ? market.currencyCode : null,
    displayRate: converts ? market.displayRate : null,
  };
}

/** True when the page prints one currency and the checkout charges another. */
export function isPresenting(market: MarketPricing): boolean {
  return Boolean(market.displayCurrency && market.displayRate);
}

// ───────────────────────── routing ─────────────────────────

/**
 * The market a country buys in: an ACTIVE market that claims it, else the catch-all primary
 * market, else null — which the caller reads as "this store has no markets, use base prices".
 */
export function pickMarket(markets: RoutableMarket[], countryCode: string | null | undefined): RoutableMarket | null {
  const code = normalizeCountry(countryCode);
  const claimed = code ? markets.find((m) => !m.isPrimary && m.status === "ACTIVE" && m.countryCodes.includes(code)) : undefined;
  return claimed ?? markets.find((m) => m.isPrimary) ?? null;
}

/**
 * Where this request thinks the buyer is, first hit wins: the country they entered at checkout
 * (kept in a cookie so the catalogue follows the address), the edge's own guess, then the store's
 * own country. Anything that isn't a plain ISO-3166 alpha-2 code is ignored — "XX" included, the
 * placeholder the analytics beacon already refuses.
 */
export function pickCountry(input: { cookie?: string | null; header?: string | null; storeCountry?: string | null }): string | null {
  return normalizeCountry(input.cookie) ?? normalizeCountry(input.header) ?? normalizeCountry(input.storeCountry);
}

function normalizeCountry(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) && v !== "XX" ? v : null;
}

// ───────────────────────── the adjustment ─────────────────────────

/**
 * A base price in this market. Rounded per unit and then multiplied by the quantity, because
 * refunds and proration (src/lib/commerce/refunds.ts) already assume line total = unit × quantity.
 */
export function marketPrice(base: number, priceAdjustmentBps: number): number {
  if (!priceAdjustmentBps) return base;
  return Math.max(0, Math.round((base * (10_000 + priceAdjustmentBps)) / 10_000));
}

/** The inverse, for a bound a shopper typed: the adjusted amount back to the catalogue's own price. */
function unadjust(amount: number, priceAdjustmentBps: number): number {
  if (!priceAdjustmentBps) return amount;
  return Math.max(0, Math.round((amount * 10_000) / (10_000 + priceAdjustmentBps)));
}

// ───────────────────────── presentment ─────────────────────────

// written out rather than 10n ** … : this file is compiled for ES2017, where BigInt *literals*
// are not available (the values are, and every browser that can run the storefront has them)
const ZERO = BigInt(0);
const TWO = BigInt(2);
const pow10 = (n: number) => BigInt(`1${"0".repeat(n)}`);

/** A decimal string as digits ÷ 10^exp, so the conversion can be done exactly in BigInt. */
function decimalParts(value: string): { digits: bigint; exp: number } | null {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!m || (!m[2] && !m[3])) return null;
  const digits = BigInt(`${m[1]}${m[2] || "0"}${m[3] ?? ""}`);
  return digits > ZERO ? { digits, exp: (m[3] ?? "").length } : null;
}

/** round(numerator / denominator), half away from zero. Denominator is always positive here. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < ZERO;
  const n = negative ? -numerator : numerator;
  const q = (TWO * n + denominator) / (TWO * denominator);
  return negative ? -q : q;
}

/**
 * A market-money amount in the currency the page prints. Without a display currency this is the
 * identity, which is what keeps every non-market store on exactly the code path it had before.
 */
export function presentAmount(amount: number, market: MarketPricing): number {
  if (!isPresenting(market)) return amount;
  const rate = decimalParts(market.displayRate!);
  if (!rate) return amount;
  const display = minorUnitDigits(market.displayCurrency!);
  const shop = minorUnitDigits(market.shopCurrency);
  return Number(divRound(BigInt(Math.round(amount)) * rate.digits * pow10(display), pow10(rate.exp + shop)));
}

/**
 * A price bound the shopper typed (in whatever the page prints) back to a catalogue price: undo
 * the conversion, then undo the market's adjustment, so the cached query keeps its own numbers and
 * stays market-independent.
 */
export function toBaseAmount(amount: number, market: MarketPricing): number {
  const rate = isPresenting(market) ? decimalParts(market.displayRate!) : null;
  if (!rate) return unadjust(amount, market.priceAdjustmentBps);
  const display = minorUnitDigits(market.displayCurrency!);
  const shop = minorUnitDigits(market.shopCurrency);
  const inShopCurrency = Number(divRound(BigInt(Math.round(amount)) * pow10(rate.exp + shop), rate.digits * pow10(display)));
  return unadjust(inShopCurrency, market.priceAdjustmentBps);
}

/** A market-money amount as the storefront prints it: "$55.00", or "€59.68 EUR" when converting. */
export function formatMarketMoney(amount: number, market: MarketPricing, locale = "en-US"): string {
  if (!isPresenting(market)) return formatMoney(amount, market.shopCurrency, locale);
  return `${formatMoney(presentAmount(amount, market), market.displayCurrency!, locale)} ${market.displayCurrency}`;
}

/** The one number that can be charged, worded for the buyer: "$55.00 USD". */
export function formatChargedMoney(amount: number, market: MarketPricing, locale = "en-US"): string {
  return `${formatMoney(amount, market.shopCurrency, locale)} ${market.shopCurrency}`;
}

// ───────────────────────── mappers ─────────────────────────

type PricedCard = { price: number; compareAtPrice: number | null };

/** A cached product card priced for this market. Cached reads stay market-independent. */
export function applyMarketToCard<T extends PricedCard>(card: T, market: MarketPricing): T {
  if (!market.priceAdjustmentBps) return card;
  return {
    ...card,
    price: marketPrice(card.price, market.priceAdjustmentBps),
    compareAtPrice: card.compareAtPrice == null ? null : marketPrice(card.compareAtPrice, market.priceAdjustmentBps),
  };
}

type PricedProduct = { variants: PricedCard[] };

/** The same for a product page: every variant, so the picker never shows two meanings of a price. */
export function applyMarketToProduct<T extends PricedProduct>(product: T, market: MarketPricing): T {
  if (!market.priceAdjustmentBps) return product;
  return { ...product, variants: product.variants.map((v) => applyMarketToCard(v, market)) };
}
