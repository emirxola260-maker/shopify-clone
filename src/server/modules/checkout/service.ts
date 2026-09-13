import "server-only";
import type Stripe from "stripe";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { COUNTRIES } from "@/lib/countries";
import { normalizeDiscountCode } from "@/lib/commerce/discounts";
import type { PricingResult } from "@/lib/commerce/pricing";
import { getStripe, stripeConfigured } from "@/server/payments/stripe";
import { releaseCartReservations, reserveForCart } from "@/server/modules/inventory/reservations";
import { afterOrderPlaced, placeOrder } from "@/server/modules/orders/place";
import { snapshotAddress, type AddressInput } from "@/server/modules/orders/core";
import { loadCheckoutContext, resolveDiscountCodes, type CheckoutContext } from "./context";
import { assertReadyToPay, buildSnapshot, hashSnapshot, priceContext, problemMessages, rejectMessage, snapshotToOrder } from "./snapshot";
import { convertStripePayment } from "./stripe-orders";
import { maybeRunCheckoutMaintenance } from "./maintenance";
import type { CheckoutPaymentMethod, CheckoutSettingsView, CheckoutView } from "./types";

/** Pseudo payment method offered when the order total is zero. */
export const FREE_PAYMENT_METHOD_ID = "free";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };
const OPEN_PI_STATUSES = new Set(["requires_payment_method", "requires_confirmation", "requires_action"]);

async function load(storeId: string, cartId: string) {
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
  const zones = ctx.profiles.flatMap((p) => p.locationGroups.flatMap((g) => g.zones));
  if (!zones.length || zones.some((z) => z.countries.some((c) => c.restOfWorld))) return COUNTRIES;
  const codes = new Set(zones.flatMap((z) => z.countries.map((c) => c.countryCode).filter((c): c is string => Boolean(c))));
  const list = COUNTRIES.filter((c) => codes.has(c.code));
  return list.length ? list : COUNTRIES;
}

async function paymentMethodsFor(storeId: string, total: number): Promise<CheckoutPaymentMethod[]> {
  if (total === 0) return [{ id: FREE_PAYMENT_METHOD_ID, kind: "MANUAL", name: "No payment required", details: null }];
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
  return {
    cartId: ctx.cart.id,
    storeName: ctx.store.name,
    currencyCode: ctx.store.currencyCode,
    taxesIncluded: ctx.store.taxesIncluded,
    email: ctx.cart.email,
    acceptsMarketing: ctx.cart.acceptsMarketing,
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
    deliveryOptions: pricing.delivery.options.map((o) => ({ handle: o.handle, type: o.type, title: o.title, description: o.description, price: o.price, pickupLocationId: o.pickupLocationId ?? null })),
    unshippable: pricing.delivery.unshippable && ctx.cart.selectedDeliveryMethodType !== "PICK_UP",
    selectedDeliveryHandle: selected?.handle ?? null,
    discountCodes: ctx.cart.discountCodes.map((code) => {
      const ok = accepted.has(code);
      const reason = rejected.get(code);
      return { code, applicable: ok, reason: ok ? null : reason ? rejectMessage(reason) : null };
    }),
    automaticDiscounts: pricing.discounts.applications.filter((a) => a.type === "AUTOMATIC" && a.totalAllocated > 0).map((a) => ({ title: a.title, amount: a.totalAllocated })),
    totals: {
      subtotal: pricing.totals.subtotalBeforeDiscounts,
      lineDiscounts: pricing.totals.productDiscount,
      orderDiscount: pricing.totals.orderDiscount,
      shipping: pricing.totals.shipping,
      shippingDiscount: pricing.totals.shippingDiscount,
      tax: pricing.totals.totalTax,
      total: pricing.totals.total,
    },
    paymentMethods,
    stripePublishableKey: stripeConfigured() ? (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null) : null,
    settings: settingsView(ctx),
    problems: problemMessages(ctx, pricing),
    countries: shippingCountries(ctx),
  };
}

/** Mark the cart as a started checkout (abandoned-checkout tracking) and run due housekeeping. */
export async function startCheckout(storeId: string, cartId: string) {
  await db.cart.updateMany({ where: { id: cartId, storeId, status: "ACTIVE", checkoutStartedAt: null }, data: { checkoutStartedAt: new Date(), lastActivityAt: new Date() } });
  maybeRunCheckoutMaintenance();
}

export async function getCheckoutView(storeId: string, cartId: string): Promise<CheckoutView | null> {
  const ctx = await load(storeId, cartId);
  if (!ctx) return null;
  const pricing = priceContext(ctx);
  // a card payment in progress must always carry the current price
  if (ctx.cart.stripePaymentIntentId && ctx.cart.pricingHash) await syncCardPayment(ctx, pricing).catch((e) => console.error("[checkout] card payment sync failed", e));
  return toView(ctx, pricing, await paymentMethodsFor(storeId, pricing.totals.total));
}

// ───────────────────────── buyer input ─────────────────────────

export async function setContact(storeId: string, cartId: string, input: { email: string; acceptsMarketing: boolean }) {
  await loadOrThrow(storeId, cartId);
  await db.cart.update({ where: { id: cartId }, data: { email: input.email.trim().toLowerCase(), acceptsMarketing: input.acceptsMarketing, lastActivityAt: new Date() } });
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
    await tx.cart.update({
      where: { id: cartId },
      data: { shippingAddressId: row.id, billingAddressId: row.id, billingSameAsShipping: true, countryCode: clean.countryCode, phone: clean.phone ?? undefined, lastActivityAt: new Date() },
    });
    const old = [...new Set([cart.shippingAddressId, cart.billingAddressId].filter((x): x is string => Boolean(x) && x !== row.id))];
    if (old.length) await tx.mailingAddress.deleteMany({ where: { id: { in: old }, storeId, ordersBilling: { none: {} }, ordersShipping: { none: {} }, fulfillmentOrders: { none: {} } } });
  });
}

export async function setDeliveryMode(storeId: string, cartId: string, mode: "SHIP" | "PICKUP") {
  await loadOrThrow(storeId, cartId);
  await db.cart.update({
    where: { id: cartId },
    data: { selectedDeliveryMethodType: mode === "PICKUP" ? "PICK_UP" : "SHIPPING", selectedDeliveryHandle: null, selectedDeliveryTitle: null, selectedDeliveryPrice: null, pickupLocationId: null, lastActivityAt: new Date() },
  });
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
}

export async function applyDiscountCode(storeId: string, cartId: string, rawCode: string) {
  const ctx = await loadOrThrow(storeId, cartId);
  const code = normalizeDiscountCode(rawCode);
  if (!code) throw new UserError("Enter a discount code");
  if (ctx.cart.discountCodes.includes(code)) return;
  const [resolved] = await resolveDiscountCodes(db, storeId, [code]);
  if (!resolved.discount) throw new UserError("Enter a valid discount code");
  // price with the new code to see whether it applies before saving it
  const trial = priceContext({ ...ctx, codes: [...ctx.codes, resolved], cart: { ...ctx.cart, discountCodes: [...ctx.cart.discountCodes, code] } });
  const rejection = trial.discounts.rejected.find((r) => r.code === code);
  if (rejection && rejection.reason !== "CUSTOMER_REQUIRED") throw new UserError(rejectMessage(rejection.reason));
  const position = ctx.cart.discountCodes.length;
  await db.cartDiscountCode.upsert({
    where: { cartId_code: { cartId, code } },
    create: { storeId, cartId, code, applicable: !rejection, discountId: resolved.discount.id, position },
    update: { applicable: !rejection, discountId: resolved.discount.id },
  });
  await touch(cartId);
}

export async function removeDiscountCode(storeId: string, cartId: string, rawCode: string) {
  await loadOrThrow(storeId, cartId);
  await db.cartDiscountCode.deleteMany({ where: { storeId, cartId, code: normalizeDiscountCode(rawCode) } });
  await touch(cartId);
}

// ───────────────────────── manual payment ─────────────────────────

/** Place the order with a manual payment method (or none when the total is zero). */
export async function completeWithManualPayment(storeId: string, cartId: string, providerId: string): Promise<{ orderToken: string }> {
  const free = providerId === FREE_PAYMENT_METHOD_ID;
  const provider = free ? null : await db.paymentProvider.findFirst({ where: { id: providerId, storeId, kind: "MANUAL", enabled: true } });
  if (!free && !provider) throw new UserError("Choose a payment method");
  let danglingPaymentIntent: string | null = null;

  const placed = await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Cart" WHERE "id" = ${cartId} AND "storeId" = ${storeId} FOR UPDATE`;
    if (!locked[0]) throw new UserError("This checkout is no longer available");
    const existing = await tx.order.findUnique({ where: { cartId }, select: { statusPageToken: true } });
    if (existing) return { statusPageToken: existing.statusPageToken, replay: true };
    const ctx = await loadCheckoutContext(tx, storeId, cartId, new Date());
    if (!ctx || ctx.cart.status !== "ACTIVE") throw new UserError("This checkout is no longer available");
    const pricing = priceContext(ctx);
    assertReadyToPay(ctx, pricing);
    if (free && pricing.totals.total !== 0) throw new UserError("Choose a payment method");
    if (!free && pricing.totals.total === 0) throw new UserError("No payment is needed for this order");
    danglingPaymentIntent = ctx.cart.stripePaymentIntentId;
    const snapshot = buildSnapshot(ctx, pricing);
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
    return { statusPageToken: order.statusPageToken, replay: false };
  }, TX_OPTIONS);

  if (!placed.replay) {
    afterOrderPlaced(storeId);
    if (danglingPaymentIntent) await cancelPaymentIntentQuietly(danglingPaymentIntent);
  }
  return { orderToken: placed.statusPageToken };
}

async function cancelPaymentIntentQuietly(id: string) {
  if (!stripeConfigured()) return;
  try {
    const pi = await getStripe().paymentIntents.retrieve(id);
    if (OPEN_PI_STATUSES.has(pi.status)) await getStripe().paymentIntents.cancel(id);
  } catch (e) {
    console.error("[checkout] could not cancel an unused PaymentIntent", e);
  }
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
  if (pricing.totals.total <= 0) throw new UserError("No payment is needed for this order");
  const pi = await freezeAndSyncPaymentIntent(ctx, pricing, provider.captureMethod, provider.id);
  if (!pi.client_secret) throw new Error("PaymentIntent has no client secret");
  return { clientSecret: pi.client_secret, paymentIntentId: pi.id };
}

/** Called whenever the checkout is viewed while a card payment is open: keep amount and snapshot current. */
async function syncCardPayment(ctx: CheckoutContext, pricing: PricingResult) {
  if (!ctx.cart.stripePaymentIntentId) return;
  try {
    assertReadyToPay(ctx, pricing);
  } catch {
    return; // not payable right now; beginCardPayment will re-freeze once it is
  }
  if (pricing.totals.total <= 0) return;
  const snapshot = buildSnapshot(ctx, pricing);
  if (hashSnapshot(snapshot) === ctx.cart.pricingHash) return;
  const provider = await stripeProvider(ctx.store.id);
  if (!provider) return;
  await freezeAndSyncPaymentIntent(ctx, pricing, provider.captureMethod, provider.id);
}

async function freezeAndSyncPaymentIntent(ctx: CheckoutContext, pricing: PricingResult, captureMethod: "AUTOMATIC" | "MANUAL", providerId: string): Promise<Stripe.PaymentIntent> {
  const storeId = ctx.store.id;
  const cartId = ctx.cart.id;
  const snapshot = buildSnapshot(ctx, pricing);
  const hash = hashSnapshot(snapshot);
  const stripe = getStripe();
  const currency = ctx.store.currencyCode.toLowerCase();
  const capture = captureMethod === "MANUAL" ? "manual" : "automatic";
  const metadata = { storeId, cartId, pricingHash: hash };

  let pi: Stripe.PaymentIntent | null = null;
  if (ctx.cart.stripePaymentIntentId) {
    const existing = await stripe.paymentIntents.retrieve(ctx.cart.stripePaymentIntentId);
    if (existing.status === "succeeded" || existing.status === "requires_capture" || existing.status === "processing") {
      throw new UserError("Your payment is already being processed");
    }
    if (OPEN_PI_STATUSES.has(existing.status) && existing.capture_method === capture && existing.currency === currency) {
      pi =
        existing.amount === snapshot.total && existing.metadata.pricingHash === hash
          ? existing
          : await stripe.paymentIntents.update(existing.id, { amount: snapshot.total, metadata });
    } else if (OPEN_PI_STATUSES.has(existing.status)) {
      await stripe.paymentIntents.cancel(existing.id).catch(() => undefined);
    }
  }
  if (!pi) {
    pi = await stripe.paymentIntents.create(
      { amount: snapshot.total, currency, capture_method: capture, automatic_payment_methods: { enabled: true }, metadata, description: `${ctx.store.name} order` },
      { idempotencyKey: `pi:${cartId}:${hash}:${capture}` },
    );
    // an idempotent replay can hand back an intent that was cancelled since
    if (pi.status === "canceled") {
      pi = await stripe.paymentIntents.create(
        { amount: snapshot.total, currency, capture_method: capture, automatic_payment_methods: { enabled: true }, metadata, description: `${ctx.store.name} order` },
        { idempotencyKey: `pi:${cartId}:${hash}:${capture}:${Date.now()}` },
      );
    }
  }

  const intent = pi;
  await db.$transaction(async (tx) => {
    await reserveForCart(tx, storeId, cartId, snapshot.reservations);
    await tx.cart.update({
      where: { id: cartId },
      data: {
        stripePaymentIntentId: intent.id,
        stripePaymentIntentStatus: intent.status,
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
  return intent;
}

/**
 * After Stripe confirms (inline or after a redirect): place the order if the payment went through.
 * Idempotent with the webhook — whichever arrives first creates the order.
 */
export async function finalizeCardPayment(storeId: string, cartId: string, paymentIntentId: string): Promise<{ orderToken: string | null; pending: boolean }> {
  if (!stripeConfigured()) throw new UserError("Card payments aren't available right now");
  const pi = await getStripe().paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
  if (pi.metadata?.cartId !== cartId || pi.metadata?.storeId !== storeId) throw new UserError("This payment doesn't belong to your checkout");
  if (pi.status === "succeeded" || pi.status === "requires_capture") {
    const order = await convertStripePayment(pi);
    return { orderToken: order.statusPageToken, pending: false };
  }
  if (pi.status === "processing") return { orderToken: null, pending: true };
  if (pi.status === "requires_payment_method" || pi.status === "canceled") {
    await db.$transaction((tx) => releaseCartReservations(tx, storeId, cartId), TX_OPTIONS);
    await db.cart.updateMany({ where: { id: cartId, storeId }, data: { stripePaymentIntentStatus: pi.status } });
    throw new UserError(pi.last_payment_error?.message ?? "Your payment was declined. Try another card or payment method.");
  }
  return { orderToken: null, pending: true };
}
