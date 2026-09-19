import "server-only";
import type Stripe from "stripe";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { COUNTRIES } from "@/lib/countries";
import { normalizeDiscountCode } from "@/lib/commerce/discounts";
import type { PricingResult } from "@/lib/commerce/pricing";
import { shippingCountryCodes, shipsEverywhere } from "@/lib/commerce/shipping";
import { getStripe, stripeConfigured } from "@/server/payments/stripe";
import { releaseCartReservations, reserveForCart } from "@/server/modules/inventory/reservations";
import { afterOrderPlaced, placeOrder } from "@/server/modules/orders/place";
import { snapshotAddress, type AddressInput } from "@/server/modules/orders/core";
import { marketForCountry, refreshCartMarket } from "@/server/modules/markets";
import { loadCheckoutContext, resolveDiscountCodes, type CheckoutContext } from "./context";
import { amountDueOf, assertReadyToPay, buildSnapshot, giftCardsFor, hashSnapshot, priceContext, problemMessages, rejectMessage, snapshotToOrder } from "./snapshot";
import { findGiftCardByCode, giftCardProblem, giftCardRejectionMessage, holdGiftCardsForCart, looksLikeGiftCardCode, releaseCartGiftCardHolds } from "@/server/modules/gift-cards";
import { convertStripePayment } from "./stripe-orders";
import { maybeRunCheckoutMaintenance } from "./maintenance";
import { trackServerEvent } from "@/server/modules/analytics/record";
import type { CheckoutPaymentMethod, CheckoutSettingsView, CheckoutView } from "./types";

/** Pseudo payment method offered when the order total is zero. */
export const FREE_PAYMENT_METHOD_ID = "free";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };
/** gift cards one checkout can combine */
const MAX_GIFT_CARDS = 5;
const OPEN_PI_STATUSES = new Set(["requires_payment_method", "requires_confirmation", "requires_action"]);

async function load(storeId: string, cartId: string) {
  // the buyer's market first: a cart made before the merchant created one, or before the buyer's
  // country changed, must not be priced by yesterday's rules on today's page
  await refreshCartMarket(storeId, cartId);
  const ctx = await loadCheckoutContext(db, storeId, cartId, new Date());
  if (!ctx || ctx.cart.status !== "ACTIVE") return null;
  return ctx;
}

async function loadOrThrow(storeId: string, cartId: string) {
  const ctx = await load(storeId, cartId);
  if (!ctx) throw new UserError("This checkout is no longer available");
  if (ctx.lines.length === 0) throw new UserError("Your cart is empty");
  return ctx;
}

async function touch(cartId: string) {
  await db.cart.update({ where: { id: cartId }, data: { lastActivityAt: new Date() } });
}

// ───────────────────────── view ─────────────────────────

function settingsView(ctx: CheckoutContext): CheckoutSettingsView {
  const req = (v: "hidden" | "optional" | "required") => (v === "hidden" ? "HIDDEN" : v === "required" ? "REQUIRED" : "OPTIONAL");
  return {
    nameRequirement: ctx.settings.nameRequirement === "firstAndLast" ? "FULL_NAME" : "LAST_NAME",
    company: req(ctx.settings.company),
    address2: req(ctx.settings.address2),
    phone: req(ctx.settings.phone),
    showMarketingOption: ctx.settings.marketingSignupEnabled,
    marketingConsentPrechecked: ctx.settings.marketingConsentPrechecked,
  };
}

/** Countries the store ships to (every country when a rest-of-world zone exists). */
function shippingCountries(ctx: CheckoutContext) {
  // the rule itself lives in shipping.ts so the admin's markets warning asks the same question; what
  // stays here is the answer's shape — real COUNTRIES rows, and every country when the union is empty
  const rows = ctx.profiles.flatMap((p) => p.locationGroups.flatMap((g) => g.zones.flatMap((z) => z.countries)));
  if (shipsEverywhere(rows)) return COUNTRIES;
  const codes = shippingCountryCodes(rows);
  const list = COUNTRIES.filter((c) => codes.has(c.code));
  return list.length ? list : COUNTRIES;
}

/** Payment methods for what is left to pay after gift cards. */
async function paymentMethodsFor(storeId: string, amountDue: number, giftCardsCover = false): Promise<CheckoutPaymentMethod[]> {
  if (amountDue === 0) return [{ id: FREE_PAYMENT_METHOD_ID, kind: "MANUAL", name: giftCardsCover ? "Paid by gift card" : "No payment required", details: giftCardsCover ? "Your gift cards cover the full order total." : null }];
  const providers = await db.paymentProvider.findMany({ where: { storeId, enabled: true }, orderBy: [{ kind: "desc" }, { position: "asc" }] });
  return providers
    .filter((p) => p.kind === "MANUAL" || stripeConfigured())
    .map((p) => ({ id: p.id, kind: p.kind, name: p.kind === "STRIPE" ? "Credit card" : p.name, details: p.kind === "MANUAL" ? (p.additionalDetails ?? null) : null }));
}

function toView(ctx: CheckoutContext, pricing: PricingResult, paymentMethods: CheckoutPaymentMethod[]): CheckoutView {
  const priced = new Map(pricing.lines.map((l) => [l.id, l]));
  const accepted = new Set(pricing.discounts.applications.map((a) => a.code).filter(Boolean));
  const rejected = new Map(pricing.discounts.rejected.map((r) => [r.code, r.reason]));
  const selected = pricing.delivery.selected;
  const gift = giftCardsFor(ctx, pricing);
  return {
    cartId: ctx.cart.id,
    storeName: ctx.store.name,
    currencyCode: ctx.store.currencyCode,
    market: { name: ctx.market.name, displayCurrencyCode: ctx.market.displayCurrency },
    taxesIncluded: ctx.store.taxesIncluded,
    email: ctx.cart.email,
    acceptsMarketing: ctx.cart.acceptsMarketing,
    customer: ctx.cart.customer ? { email: ctx.cart.customer.email, name: [ctx.cart.customer.firstName, ctx.cart.customer.lastName].filter(Boolean).join(" ") || null } : null,
    accounts: ctx.store.customerAccounts,
    shippingAddress: ctx.cart.shippingAddress,
    requiresShipping: pricing.totals.requiresShipping,
    deliveryMode: ctx.cart.selectedDeliveryMethodType === "PICK_UP" ? "PICKUP" : "SHIP",
    pickupAvailable: pricing.delivery.pickupAvailable,
    lines: ctx.lines.map((l) => {
      const p = priced.get(l.id);
      return {
        id: l.id,
        title: l.title,
        variantTitle: l.variantTitle,
        imageUrl: l.imageUrl,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        originalTotal: p?.originalTotal ?? l.unitPrice * l.quantity,
        discountedTotal: p?.discountedTotal ?? l.unitPrice * l.quantity,
        available: p?.available ?? true,
      };
    }),
    deliveryOptions: pricing.delivery.options.map((o) => ({
      handle: o.handle,
      type: o.type,
      title: o.title,
      description: o.type === "PICK_UP" ? pickupDescription(ctx, o.pickupLocationId ?? null) : o.description,
      price: o.price,
      pickupLocationId: o.pickupLocationId ?? null,
    })),
    unshippable: pricing.delivery.unshippable && ctx.cart.selectedDeliveryMethodType !== "PICK_UP",
    selectedDeliveryHandle: selected?.handle ?? null,
    discountCodes: ctx.cart.discountCodes.map((code) => {
      const ok = accepted.has(code);
      const reason = rejected.get(code);
      const discount = ctx.codes.find((c) => c.code === code)?.discount ?? null;
      return { code, applicable: ok, reason: ok ? null : reason ? rejectMessage(reason, discount) : null };
    }),
    automaticDiscounts: pricing.discounts.applications.filter((a) => a.type === "AUTOMATIC" && a.totalAllocated > 0).map((a) => ({ title: a.title, amount: a.totalAllocated })),
    giftCards: gift.cards.map((c) => ({ id: c.id, lastCharacters: c.lastCharacters, amount: c.amount, balance: c.balance, problem: c.problem })),
    giftCardsAccepted: ctx.store.giftCardsEnabled,
    totals: {
      subtotal: pricing.totals.subtotalBeforeDiscounts,
      lineDiscounts: pricing.totals.productDiscount,
      orderDiscount: pricing.totals.orderDiscount,
      shipping: pricing.totals.shipping,
      shippingDiscount: pricing.totals.shippingDiscount,
      tax: pricing.totals.totalTax,
      total: pricing.totals.total,
      giftCards: gift.covered,
      amountDue: gift.amountDue,
    },
    paymentMethods,
    stripePublishableKey: stripeConfigured() ? (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null) : null,
    settings: settingsView(ctx),
    problems: problemMessages(ctx, pricing),
    countries: shippingCountries(ctx),
    paymentKey: hashSnapshot(buildSnapshot(ctx, pricing)),
  };
}

const PICKUP_TIME: Record<string, string> = {
  ONE_HOUR: "Usually ready in 1 hour",
  TWO_HOURS: "Usually ready in 2 hours",
  FOUR_HOURS: "Usually ready in 4 hours",
  TWENTY_FOUR_HOURS: "Usually ready in 24 hours",
  TWO_TO_FOUR_DAYS: "Usually ready in 2–4 days",
  FIVE_OR_MORE_DAYS: "Usually ready in 5 or more days",
};

/** "5 Depot Rd, Springfield IL 62702 · Usually ready in 24 hours" */
function pickupDescription(ctx: CheckoutContext, locationId: string | null) {
  const loc = ctx.pickupLocations.find((l) => l.id === locationId);
  if (!loc) return null;
  const a = loc.address;
  const address = [a.address1, a.address2, [a.city, a.provinceCode, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [address, PICKUP_TIME[loc.pickupTime] ?? null].filter(Boolean).join(" · ") || null;
}

/** Mark the cart as a started checkout (abandoned-checkout tracking) and run due housekeeping. */
export async function startCheckout(storeId: string, cartId: string) {
  await db.cart.updateMany({ where: { id: cartId, storeId, status: "ACTIVE", checkoutStartedAt: null }, data: { checkoutStartedAt: new Date(), lastActivityAt: new Date() } });
  trackServerEvent(storeId, "CHECKOUT_STARTED", { cartId });
  maybeRunCheckoutMaintenance();
}

export async function getCheckoutView(storeId: string, cartId: string): Promise<CheckoutView | null> {
  const ctx = await load(storeId, cartId);
  if (!ctx) return null;
  const pricing = priceContext(ctx);
  const gift = giftCardsFor(ctx, pricing);
  return toView(ctx, pricing, await paymentMethodsFor(storeId, gift.amountDue, gift.covered > 0));
}

// ───────────────────────── buyer input ─────────────────────────
// Every change to what is being bought retires an open card payment (see retireOpenPayment): the
// buyer then pays through a fresh intent created for exactly the price the page shows.

export async function setContact(storeId: string, cartId: string, input: { email: string; acceptsMarketing: boolean }) {
  const ctx = await loadOrThrow(storeId, cartId);
  const email = input.email.trim().toLowerCase();
  // a logged-in customer checks out with their account's email
  const accountEmail = ctx.cart.customer?.email?.toLowerCase() ?? null;
  if (ctx.cart.customerId && accountEmail && email !== accountEmail) throw new UserError("Log out to check out with a different email");
  await db.cart.update({ where: { id: cartId }, data: { email, acceptsMarketing: input.acceptsMarketing, lastActivityAt: new Date() } });
  trackServerEvent(storeId, "CHECKOUT_CONTACT_INFO_SUBMITTED", { cartId });
  await retireOpenPayment(storeId, cartId);
}

/**
 * Follow the storefront login: link the checkout to the logged-in customer (their email, their
 * default address when none is entered yet, and customer-only discounts), or unlink it once they
 * logged out. The customer always comes from the session, never from the client.
 */
export async function syncCheckoutCustomer(storeId: string, cartId: string, customer: { id: string; email: string | null } | null) {
  const cart = await db.cart.findFirst({ where: { id: cartId, storeId, status: "ACTIVE" }, select: { customerId: true, email: true, shippingAddressId: true } });
  if (!cart) return;
  if (!customer) {
    if (!cart.customerId) return;
    await db.cart.update({ where: { id: cartId }, data: { customerId: null } });
    await retireOpenPayment(storeId, cartId);
    return;
  }
  const email = customer.email?.toLowerCase() ?? null;
  if (cart.customerId === customer.id && (!email || cart.email === email)) return;
  const profile = await db.customer.findFirst({ where: { id: customer.id, storeId }, select: { defaultAddress: true } });
  const a = !cart.shippingAddressId ? profile?.defaultAddress : null;
  await db.$transaction(async (tx) => {
    const row =
      a?.countryCode && a.address1 && a.city && a.lastName
        ? await snapshotAddress(tx, storeId, { firstName: a.firstName, lastName: a.lastName, company: a.company, address1: a.address1, address2: a.address2, city: a.city, province: a.province, provinceCode: a.provinceCode, country: a.country, countryCode: a.countryCode, zip: a.zip, phone: a.phone })
        : null;
    await tx.cart.update({
      where: { id: cartId },
      data: {
        customerId: customer.id,
        email: email ?? cart.email,
        ...(row ? { shippingAddressId: row.id, billingAddressId: row.id, billingSameAsShipping: true, countryCode: row.countryCode } : {}),
      },
    });
  }, TX_OPTIONS);
  await retireOpenPayment(storeId, cartId);
}

export async function setShippingAddress(storeId: string, cartId: string, address: AddressInput) {
  const ctx = await loadOrThrow(storeId, cartId);
  if (!COUNTRIES.some((c) => c.code === address.countryCode)) throw new UserError("Choose a country");
  if (!shippingCountries(ctx).some((c) => c.code === address.countryCode)) throw new UserError("We don't ship to this country yet");
  const s = ctx.settings;
  if (s.nameRequirement === "firstAndLast" && !address.firstName) throw new UserError("Enter a first name");
  if (s.company === "required" && !address.company) throw new UserError("Enter a company name");
  if (s.address2 === "required" && !address.address2) throw new UserError("Enter an apartment, suite, etc.");
  if (s.phone === "required" && !address.phone) throw new UserError("Enter a phone number");
  const country = COUNTRIES.find((c) => c.code === address.countryCode)?.name ?? null;
  const clean: AddressInput = {
    ...address,
    country,
    company: s.company === "hidden" ? null : address.company,
    address2: s.address2 === "hidden" ? null : address.address2,
    phone: s.phone === "hidden" ? null : address.phone,
  };
  await db.$transaction(async (tx) => {
    const cart = await tx.cart.findUniqueOrThrow({ where: { id: cartId }, select: { shippingAddressId: true, billingAddressId: true } });
    const row = await snapshotAddress(tx, storeId, clean);
    // the destination the order really ships to decides the market from here on, whatever the edge
    // header guessed; retireOpenPayment below cancels an intent frozen at the old price
    const market = await marketForCountry(tx, ctx.store, clean.countryCode);
    await tx.cart.update({
      where: { id: cartId },
      data: { shippingAddressId: row.id, billingAddressId: row.id, billingSameAsShipping: true, countryCode: clean.countryCode, marketId: market.id, phone: clean.phone ?? undefined, lastActivityAt: new Date() },
    });
    const old = [...new Set([cart.shippingAddressId, cart.billingAddressId].filter((x): x is string => Boolean(x) && x !== row.id))];
    if (old.length) await tx.mailingAddress.deleteMany({ where: { id: { in: old }, storeId, ordersBilling: { none: {} }, ordersShipping: { none: {} }, fulfillmentOrders: { none: {} } } });
  });
  trackServerEvent(storeId, "CHECKOUT_SHIPPING_INFO_SUBMITTED", { cartId });
  await retireOpenPayment(storeId, cartId);
}

export async function setDeliveryMode(storeId: string, cartId: string, mode: "SHIP" | "PICKUP") {
  await loadOrThrow(storeId, cartId);
  await db.cart.update({
    where: { id: cartId },
    data: { selectedDeliveryMethodType: mode === "PICKUP" ? "PICK_UP" : "SHIPPING", selectedDeliveryHandle: null, selectedDeliveryTitle: null, selectedDeliveryPrice: null, pickupLocationId: null, lastActivityAt: new Date() },
  });
  await retireOpenPayment(storeId, cartId);
}

export async function selectDelivery(storeId: string, cartId: string, handle: string) {
  const ctx = await loadOrThrow(storeId, cartId);
  const pricing = priceContext(ctx);
  const option = pricing.delivery.options.find((o) => o.handle === handle);
  if (!option) throw new UserError("That delivery method is no longer available");
  await db.cart.update({
    where: { id: cartId },
    data: {
      selectedDeliveryHandle: option.handle,
      selectedDeliveryMethodType: option.type === "PICK_UP" ? "PICK_UP" : option.type === "NONE" ? "NONE" : "SHIPPING",
      selectedDeliveryTitle: option.title,
      selectedDeliveryPrice: option.price,
      pickupLocationId: option.pickupLocationId ?? null,
      lastActivityAt: new Date(),
    },
  });
  await retireOpenPayment(storeId, cartId);
}

/**
 * The checkout's "Discount code or gift card" field: a discount code when one matches, otherwise a
 * gift card of this store.
 */
export async function applyDiscountCode(storeId: string, cartId: string, rawCode: string) {
  const ctx = await loadOrThrow(storeId, cartId);
  const code = normalizeDiscountCode(rawCode);
  if (!code) throw new UserError(ctx.store.giftCardsEnabled ? "Enter a discount code or gift card" : "Enter a discount code");
  if (ctx.cart.discountCodes.includes(code)) return;
  const [resolved] = await resolveDiscountCodes(db, storeId, [code]);
  if (!resolved.discount) {
    if (ctx.store.giftCardsEnabled && looksLikeGiftCardCode(rawCode)) return applyGiftCard(ctx, rawCode);
    throw new UserError(ctx.store.giftCardsEnabled ? "Enter a valid discount code or gift card" : "Enter a valid discount code");
  }
  // price with the new code to see whether it applies before saving it
  const trial = priceContext({ ...ctx, codes: [...ctx.codes, resolved], cart: { ...ctx.cart, discountCodes: [...ctx.cart.discountCodes, code] } });
  const rejection = trial.discounts.rejected.find((r) => r.code === code);
  if (rejection && rejection.reason !== "CUSTOMER_REQUIRED") throw new UserError(rejectMessage(rejection.reason, resolved.discount));
  const position = ctx.cart.discountCodes.length;
  await db.cartDiscountCode.upsert({
    where: { cartId_code: { cartId, code } },
    create: { storeId, cartId, code, applicable: !rejection, discountId: resolved.discount.id, position },
    update: { applicable: !rejection, discountId: resolved.discount.id },
  });
  await touch(cartId);
  await retireOpenPayment(storeId, cartId);
}

async function applyGiftCard(ctx: CheckoutContext, rawCode: string) {
  const storeId = ctx.store.id;
  const cartId = ctx.cart.id;
  const card = await findGiftCardByCode(db, storeId, rawCode);
  if (!card) throw new UserError("Enter a valid discount code or gift card");
  if (ctx.giftCards.some((g) => g.id === card.id)) return;
  const problem = giftCardProblem(card, ctx.store.currencyCode, new Date());
  if (problem) throw new UserError(giftCardRejectionMessage(problem));
  if (ctx.giftCards.length >= MAX_GIFT_CARDS) throw new UserError(`You can use up to ${MAX_GIFT_CARDS} gift cards on one order`);
  const pricing = priceContext(ctx);
  const gift = giftCardsFor(ctx, pricing);
  if (gift.amountDue === 0 && gift.covered > 0) throw new UserError("Your gift cards already cover this order");
  if (ctx.lines.every((l) => l.isGiftCard)) throw new UserError("Gift cards can't be used to buy gift cards");
  await db.cartAppliedGiftCard.upsert({
    where: { cartId_giftCardId: { cartId, giftCardId: card.id } },
    create: { storeId, cartId, giftCardId: card.id, amountUsed: 0, balanceAtApply: card.balance },
    update: {},
  });
  await touch(cartId);
  await retireOpenPayment(storeId, cartId);
}

/** Take an applied gift card off the checkout. */
export async function removeGiftCard(storeId: string, cartId: string, giftCardId: string) {
  await loadOrThrow(storeId, cartId);
  await db.cartAppliedGiftCard.deleteMany({ where: { storeId, cartId, giftCardId } });
  await touch(cartId);
  await retireOpenPayment(storeId, cartId);
}

export async function removeDiscountCode(storeId: string, cartId: string, rawCode: string) {
  await loadOrThrow(storeId, cartId);
  await db.cartDiscountCode.deleteMany({ where: { storeId, cartId, code: normalizeDiscountCode(rawCode) } });
  await touch(cartId);
  await retireOpenPayment(storeId, cartId);
}

// ───────────────────────── open card payments ─────────────────────────

const MOVED_ON = new Set(["processing", "succeeded", "requires_capture"]);

/**
 * Cancel an intent so it can never be paid. Throws a UserError when it can't be cancelled because the
 * payment is already going through (the webhook will turn it into an order).
 */
async function retireIntent(id: string) {
  const stripe = getStripe();
  try {
    await stripe.paymentIntents.cancel(id);
  } catch (e) {
    const now = await stripe.paymentIntents.retrieve(id);
    if (now.status === "canceled") return;
    if (MOVED_ON.has(now.status)) throw new UserError("Your payment is already being processed");
    throw e;
  }
}

/**
 * The cart or the checkout changed while a card payment was open. Intents are never re-priced in place
 * (a buyer could be looking at the old amount): the open one is cancelled and its stock and gift card
 * holds released; checkout asks for a new intent at the new price. The intent id and last snapshot stay
 * on the cart, so a payment that was already going through still becomes an order when its webhook
 * arrives — and consumes both holds.
 *
 * The return value is that last sentence, as a boolean: **true** when this cart is now free of any
 * payment that could still become an order, **false** when a payment moved past cancelling
 * (`processing`, `succeeded`, `requires_capture`) and its reservation and gift card hold are
 * therefore still owed to the order the webhook will place. Every caller that only re-prices ignores
 * it; a caller that is about to take the cart's stock or money away must not (see `settleCartPayment`).
 */
async function retireOpenPayment(storeId: string, cartId: string): Promise<boolean> {
  if (!stripeConfigured()) return true;
  const cart = await db.cart.findFirst({ where: { id: cartId, storeId, status: "ACTIVE" }, select: { stripePaymentIntentId: true } });
  if (!cart?.stripePaymentIntentId) return true;
  const pi = await getStripe().paymentIntents.retrieve(cart.stripePaymentIntentId);
  // an intent already cancelled released its holds when it was cancelled; one that moved on has not
  if (!OPEN_PI_STATUSES.has(pi.status)) return !MOVED_ON.has(pi.status);
  try {
    await retireIntent(pi.id);
  } catch (e) {
    if (e instanceof UserError) return false; // it went through after all: its order will consume the holds
    throw e;
  }
  await db.$transaction(async (tx) => {
    await releaseCartReservations(tx, storeId, cartId);
    await releaseCartGiftCardHolds(tx, storeId, cartId);
  }, TX_OPTIONS);
  return true;
}

/** Called by the cart module after a line is added, changed or removed. */
export async function onCartChanged(storeId: string, cartId: string) {
  await retireOpenPayment(storeId, cartId);
}

/**
 * Settle a cart's open card payment on behalf of something that is about to take the cart's stock
 * and gift card money away — today the login-time cart merge, which releases the losing cart's
 * `InventoryReservation` and `GiftCardHold` rows.
 *
 * `false` means: don't. The payment moved past cancelling, the holds belong to the order its webhook
 * is about to place, and the cart has to be left exactly as it is — ACTIVE, with its intent id and
 * both holds. Re-reading `stripePaymentIntentId` is not a substitute: `retireIntent` cancels at
 * Stripe and never clears the column.
 */
export async function settleCartPayment(storeId: string, cartId: string): Promise<boolean> {
  return retireOpenPayment(storeId, cartId);
}

// ───────────────────────── manual payment ─────────────────────────

/** Place the order with a manual payment method (or none when the total is zero). */
export async function completeWithManualPayment(storeId: string, cartId: string, providerId: string, expectedPaymentKey?: string | null): Promise<{ orderToken: string }> {
  const free = providerId === FREE_PAYMENT_METHOD_ID;
  const provider = free ? null : await db.paymentProvider.findFirst({ where: { id: providerId, storeId, kind: "MANUAL", enabled: true } });
  if (!free && !provider) throw new UserError("Choose a payment method");

  // A card payment for this checkout is settled first: either it already went through and becomes the
  // order, or it is cancelled so it can never be paid next to a manual order.
  const cardIntentId = (await db.cart.findFirst({ where: { id: cartId, storeId }, select: { stripePaymentIntentId: true } }))?.stripePaymentIntentId ?? null;
  if (cardIntentId && stripeConfigured()) {
    const pi = await getStripe().paymentIntents.retrieve(cardIntentId, { expand: ["latest_charge"] });
    if (pi.status === "succeeded" || pi.status === "requires_capture") return { orderToken: (await convertStripePayment(pi)).statusPageToken };
    if (pi.status === "processing") throw new UserError("Your card payment is still being processed. We'll email you as soon as your order is confirmed.");
    if (OPEN_PI_STATUSES.has(pi.status)) await retireIntent(pi.id);
  }

  const placed = await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Cart" WHERE "id" = ${cartId} AND "storeId" = ${storeId} FOR UPDATE`;
    if (!locked[0]) throw new UserError("This checkout is no longer available");
    const existing = await tx.order.findUnique({ where: { cartId }, select: { id: true, statusPageToken: true } });
    if (existing) return { orderId: existing.id, statusPageToken: existing.statusPageToken, replay: true };
    // a card payment for this checkout may already hold the gift card money (retired just above);
    // loadCheckoutContext prices the cart's own holds back in, as it does its own reservations
    const ctx = await loadCheckoutContext(tx, storeId, cartId, new Date());
    if (!ctx || ctx.cart.status !== "ACTIVE") throw new UserError("This checkout is no longer available");
    // a new card payment was started in another window after we settled the old one
    if (ctx.cart.stripePaymentIntentId !== cardIntentId) throw new UserError("Your checkout changed in another window. Review it and try again.");
    const pricing = priceContext(ctx);
    assertReadyToPay(ctx, pricing);
    // the cart may have changed in another tab since the buyer read the total on this page
    if (expectedPaymentKey && hashSnapshot(buildSnapshot(ctx, pricing)) !== expectedPaymentKey) throw new UserError("Your order changed. Review the new total and try again.");
    const snapshot = buildSnapshot(ctx, pricing);
    const due = amountDueOf(snapshot);
    if (free && due !== 0) throw new UserError("Choose a payment method");
    if (!free && due === 0) throw new UserError("No payment is needed for this order");
    const order = await placeOrder(tx, {
      ...snapshotToOrder(snapshot),
      storeId,
      payment: free ? { kind: "none" } : { kind: "manual", providerId: provider!.id, gatewayName: provider!.name },
      paymentTaken: false,
      holdUnpaid: ctx.settings.holdUnpaidFulfillment,
      sourceName: "web",
      cartId,
      landingSite: ctx.cart.landingSite,
      referringSite: ctx.cart.referringSite,
    });
    await tx.cart.update({ where: { id: cartId }, data: { paymentProviderId: provider?.id ?? null } });
    return { orderId: order.orderId, statusPageToken: order.statusPageToken, replay: false };
  }, TX_OPTIONS);

  if (!placed.replay) {
    afterOrderPlaced(storeId);
    trackServerEvent(storeId, "CHECKOUT_COMPLETED", { cartId, orderId: placed.orderId });
  }
  return { orderToken: placed.statusPageToken };
}

// ───────────────────────── card payment (Stripe) ─────────────────────────

async function stripeProvider(storeId: string) {
  if (!stripeConfigured()) return null;
  return db.paymentProvider.findFirst({ where: { storeId, kind: "STRIPE", enabled: true } });
}

/**
 * Freeze the price for a card payment (Appendix C): snapshot + hash on the cart, stock reserved,
 * and a PaymentIntent for exactly that amount carrying { storeId, cartId, pricingHash }.
 */
export async function beginCardPayment(storeId: string, cartId: string): Promise<{ clientSecret: string; paymentIntentId: string }> {
  const provider = await stripeProvider(storeId);
  if (!provider) throw new UserError("Card payments aren't available right now");
  const ctx = await loadOrThrow(storeId, cartId);
  const pricing = priceContext(ctx);
  assertReadyToPay(ctx, pricing);
  if (giftCardsFor(ctx, pricing).amountDue <= 0) throw new UserError("No payment is needed for this order");
  const pi = await freezeAndCreatePaymentIntent(ctx, pricing, provider.captureMethod, provider.id);
  if (!pi.client_secret) throw new Error("PaymentIntent has no client secret");
  return { clientSecret: pi.client_secret, paymentIntentId: pi.id };
}

async function freezeAndCreatePaymentIntent(ctx: CheckoutContext, pricing: PricingResult, captureMethod: "AUTOMATIC" | "MANUAL", providerId: string): Promise<Stripe.PaymentIntent> {
  const storeId = ctx.store.id;
  const cartId = ctx.cart.id;
  const snapshot = buildSnapshot(ctx, pricing);
  const hash = hashSnapshot(snapshot);
  // the card pays what gift cards leave, and the gift cards are taken now (step 2): the card charge
  // settles at Stripe long before the order is written, so a gift card charged at placement could
  // already have been spent by a second checkout in between
  const amount = amountDueOf(snapshot);
  const stripe = getStripe();
  const currency = ctx.store.currencyCode.toLowerCase();
  const capture = captureMethod === "MANUAL" ? "manual" : "automatic";
  const metadata = { storeId, cartId, pricingHash: hash };

  // 1) the current intent is reused only if it charges exactly this frozen price; otherwise it is
  //    cancelled BEFORE the price changes, so it can never be paid at a stale amount
  let reuse: Stripe.PaymentIntent | null = null;
  if (ctx.cart.stripePaymentIntentId) {
    const existing = await stripe.paymentIntents.retrieve(ctx.cart.stripePaymentIntentId);
    if (MOVED_ON.has(existing.status)) throw new UserError("Your payment is already being processed");
    const same = OPEN_PI_STATUSES.has(existing.status) && existing.amount === amount && existing.metadata?.pricingHash === hash && existing.capture_method === capture && existing.currency === currency;
    if (same && ctx.cart.pricingHash === hash) reuse = existing;
    else if (OPEN_PI_STATUSES.has(existing.status)) await retireIntent(existing.id);
  }

  // 2) hold the stock and the gift card money and freeze the price under the cart lock; sold-out DENY
  //    items and gift card balances are re-checked under row locks, so a shortfall of either stops
  //    here, with a UserError, before anything new can be charged
  const strict = new Set(snapshot.lines.filter((l) => l.tracked && l.inventoryPolicy === "DENY" && l.inventoryItemId).map((l) => l.inventoryItemId!));
  const titles = new Map(snapshot.lines.filter((l) => l.inventoryItemId).map((l) => [l.inventoryItemId!, l.variantTitle ? `${l.title} (${l.variantTitle})` : l.title]));
  if (!reuse) {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ status: string; stripePaymentIntentId: string | null }[]>`SELECT "status", "stripePaymentIntentId" FROM "Cart" WHERE "id" = ${cartId} FOR UPDATE`;
      if (locked[0]?.status !== "ACTIVE") throw new UserError("This checkout is already complete");
      if (locked[0].stripePaymentIntentId !== ctx.cart.stripePaymentIntentId) throw new UserError("Your checkout changed in another window. Review it and try again.");
      // the money expires with the stock, to the millisecond: one sweep gives a dead checkout back
      const expiresAt = await reserveForCart(tx, storeId, cartId, snapshot.reservations, { strict, titles });
      await holdGiftCardsForCart(tx, storeId, cartId, snapshot.giftCards ?? [], { expiresAt, currencyCode: ctx.store.currencyCode });
      await tx.cart.update({
        where: { id: cartId },
        data: {
          paymentStartedAt: new Date(),
          paymentProviderId: providerId,
          pricingSnapshot: snapshot,
          pricingHash: hash,
          subtotalAmount: pricing.totals.subtotal,
          totalDiscountAmount: pricing.totals.productDiscount + pricing.totals.orderDiscount + pricing.totals.shippingDiscount,
          totalShippingAmount: pricing.totals.shipping ?? 0,
          totalTaxAmount: pricing.totals.totalTax,
          totalAmount: pricing.totals.total,
        },
      });
    }, TX_OPTIONS);
  }

  // 3) the intent for exactly this price (a fresh one whenever the price changed)
  let pi = reuse;
  if (!pi) {
    const params = { amount, currency, capture_method: capture, automatic_payment_methods: { enabled: true }, metadata, description: `${ctx.store.name} order` } as const;
    pi = await stripe.paymentIntents.create(params, { idempotencyKey: `pi:${cartId}:${hash}:${capture}` });
    // an idempotent replay can hand back an intent that was cancelled since
    if (pi.status === "canceled") pi = await stripe.paymentIntents.create(params, { idempotencyKey: `pi:${cartId}:${hash}:${capture}:${Date.now()}` });
    await db.cart.update({ where: { id: cartId }, data: { stripePaymentIntentId: pi.id, stripePaymentIntentStatus: pi.status } });
  }
  return pi;
}

/**
 * After Stripe confirms (inline or after a redirect): place the order if the payment went through.
 * Idempotent with the webhook — whichever arrives first creates the order.
 */
export async function finalizeCardPayment(storeId: string, cartId: string, paymentIntentId: string): Promise<{ orderToken: string | null; pending: boolean }> {
  if (!stripeConfigured()) throw new UserError("Card payments aren't available right now");
  let pi: Stripe.PaymentIntent;
  try {
    pi = await getStripe().paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
  } catch (e) {
    const err = e as { code?: unknown; type?: unknown } | null;
    if (err?.code === "resource_missing" || err?.type === "StripeInvalidRequestError") throw new UserError("We couldn't find this payment. Return to checkout to try again.");
    throw e;
  }
  if (pi.metadata?.cartId !== cartId || pi.metadata?.storeId !== storeId) throw new UserError("This payment doesn't belong to your checkout");
  if (pi.status === "succeeded" || pi.status === "requires_capture") {
    const order = await convertStripePayment(pi);
    trackServerEvent(storeId, "CHECKOUT_COMPLETED", { cartId, orderId: order.orderId });
    return { orderToken: order.statusPageToken, pending: false };
  }
  if (pi.status === "processing") return { orderToken: null, pending: true };
  if (pi.status === "requires_payment_method" || pi.status === "canceled") {
    // the same intent can be retried with another card, so both holds — stock and gift card money —
    // stay until they expire or the checkout changes; only the status is recorded
    await db.cart.updateMany({ where: { id: cartId, storeId, stripePaymentIntentId: pi.id }, data: { stripePaymentIntentStatus: pi.status } });
    throw new UserError(pi.last_payment_error?.message ?? (pi.status === "canceled" ? "Your order changed. Review the new total and pay again." : "Your payment was declined. Try another card or payment method."));
  }
  return { orderToken: null, pending: true };
}
