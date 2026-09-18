import "server-only";
import type Stripe from "stripe";
import { db } from "@/server/db";
import { formatMoney } from "@/lib/money";
import { getStripe } from "@/server/payments/stripe";
import { releaseCartReservations } from "@/server/modules/inventory/reservations";
import { releaseCartGiftCardHolds } from "@/server/modules/gift-cards";
import { afterOrderPlaced, placeOrder } from "@/server/modules/orders/place";
import { logOrderEvent } from "@/server/modules/orders/core";
import { recomputeOrder, settleRefundTotal } from "@/server/modules/orders/operations";
import { parseSnapshot, snapshotToOrder } from "./snapshot";

/**
 * Stripe → order bridge (docs/PLAN.md Appendix C "Stripe path"). Everything here is idempotent:
 * the redirect finalizer and the webhook may both run for the same PaymentIntent, in any order,
 * any number of times. After money is taken nothing may fail on stock or discount limits.
 */

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };
const AUTHORIZATION_DAYS = 7;

function chargeOf(pi: Stripe.PaymentIntent): Promise<Stripe.Charge | null> | Stripe.Charge | null {
  if (!pi.latest_charge) return null;
  if (typeof pi.latest_charge === "object") return pi.latest_charge;
  return getStripe().charges.retrieve(pi.latest_charge);
}

function describeCard(charge: Stripe.Charge | null) {
  const card = charge?.payment_method_details?.card;
  if (!card) return { formattedGateway: "Card", accountNumber: null, details: null };
  const brand = card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : "Card";
  return {
    formattedGateway: `${brand} •••• ${card.last4 ?? ""}`.trim(),
    accountNumber: card.last4 ? `•••• ${card.last4}` : null,
    details: { brand: card.brand ?? null, last4: card.last4 ?? null, expMonth: card.exp_month ?? null, expYear: card.exp_year ?? null, wallet: card.wallet?.type ?? null, country: card.country ?? null },
  };
}

export type ConvertedOrder = { orderId: string; statusPageToken: string; storeId: string };

/** Create (or find) the order for a succeeded / authorized PaymentIntent. */
export async function convertStripePayment(pi: Stripe.PaymentIntent): Promise<ConvertedOrder> {
  const cartId = pi.metadata?.cartId;
  const storeId = pi.metadata?.storeId;
  if (!cartId || !storeId) throw new Error(`PaymentIntent ${pi.id} has no checkout metadata`);
  const charge = await chargeOf(pi);
  const card = describeCard(charge);
  const manual = pi.capture_method === "manual";

  const result = await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Cart" WHERE "id" = ${cartId} AND "storeId" = ${storeId} FOR UPDATE`;
    if (!locked[0]) throw new Error(`Cart ${cartId} not found for PaymentIntent ${pi.id}`);
    const cart = await tx.cart.findUniqueOrThrow({ where: { id: cartId }, include: { order: { select: { id: true, statusPageToken: true } } } });
    // Money that Stripe took is never dropped. A payment on an intent the cart has since replaced still
    // becomes the order (flagged below), and a payment for a checkout that already became an order is
    // recorded on that order and flagged so the merchant can refund the duplicate.
    const replacedIntent = cart.stripePaymentIntentId !== pi.id;

    if (cart.order) {
      const known = await tx.orderTransaction.findFirst({ where: { orderId: cart.order.id, stripePaymentIntentId: pi.id }, select: { id: true } });
      if (known) {
        // replay: record a later capture of an authorization if we have not seen it yet
        await recordCaptureIfNew(tx, storeId, cart.order.id, pi, charge);
      } else {
        await recordExtraPayment(tx, storeId, cart.order.id, pi, charge, card);
      }
      return { orderId: cart.order.id, statusPageToken: cart.order.statusPageToken, created: false };
    }

    const snapshot = parseSnapshot(cart.pricingSnapshot);
    if (!snapshot) throw new Error(`Cart ${cartId} has no pricing snapshot for PaymentIntent ${pi.id}`);
    const amount = manual ? (pi.amount_capturable || pi.amount) : pi.amount_received || pi.amount;
    const placed = await placeOrder(tx, {
      ...snapshotToOrder(snapshot),
      storeId,
      payment: {
        kind: "stripe",
        transactionKind: manual && pi.status === "requires_capture" ? "AUTHORIZATION" : "SALE",
        amount,
        paymentIntentId: pi.id,
        chargeId: charge?.id ?? null,
        balanceTransactionId: typeof charge?.balance_transaction === "string" ? charge.balance_transaction : (charge?.balance_transaction?.id ?? null),
        paymentDetails: card.details,
        accountNumber: card.accountNumber,
        formattedGateway: card.formattedGateway,
        authorizationExpiresAt: manual && pi.status === "requires_capture" ? new Date((pi.created + AUTHORIZATION_DAYS * 86_400) * 1000) : null,
        providerId: cart.paymentProviderId,
        test: !pi.livemode,
      },
      paymentTaken: true,
      sourceName: "web",
      cartId,
      landingSite: cart.landingSite,
      referringSite: cart.referringSite,
    });
    if (replacedIntent || cart.pricingHash !== pi.metadata.pricingHash) {
      await logOrderEvent(tx, storeId, placed.orderId, "attention", "The card payment was made for an earlier version of this checkout. Check the items and total against the payment.", { critical: true });
    }
    await tx.cart.update({ where: { id: cartId }, data: { stripePaymentIntentStatus: pi.status } });
    return { orderId: placed.orderId, statusPageToken: placed.statusPageToken, created: true };
  }, TX_OPTIONS);

  if (result.created) afterOrderPlaced(storeId);
  return { orderId: result.orderId, statusPageToken: result.statusPageToken, storeId };
}

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/** A second payment for a checkout that is already an order: keep the money on record and flag it. */
async function recordExtraPayment(tx: Tx, storeId: string, orderId: string, pi: Stripe.PaymentIntent, charge: Stripe.Charge | null, card: ReturnType<typeof describeCard>) {
  await lockOrderRow(tx, orderId);
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { currencyCode: true } });
  const authorized = pi.status === "requires_capture";
  const amount = authorized ? pi.amount_capturable || pi.amount : pi.amount_received || pi.amount;
  await tx.orderTransaction.create({
    data: {
      storeId, orderId, kind: authorized ? "AUTHORIZATION" : "SALE", status: "SUCCESS", amount, currencyCode: order.currencyCode, gateway: "stripe", formattedGateway: card.formattedGateway,
      stripePaymentIntentId: pi.id, stripeChargeId: charge?.id ?? null, paymentDetails: card.details ?? undefined, accountNumber: card.accountNumber, test: !pi.livemode,
      authorizationExpiresAt: authorized ? new Date((pi.created + AUTHORIZATION_DAYS * 86_400) * 1000) : null,
    },
  });
  await logOrderEvent(tx, storeId, orderId, "attention", `The buyer also paid ${formatMoney(amount, order.currencyCode)} by card (${card.formattedGateway}) for this order. Refund or void the duplicate payment.`, { critical: true });
  await recomputeOrder(tx, orderId);
}

/** Lock order: Cart → Order everywhere, so the admin's capture (Order only) and this can't interleave. */
async function lockOrderRow(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
}

async function recordCaptureIfNew(tx: Tx, storeId: string, orderId: string, pi: Stripe.PaymentIntent, charge: Stripe.Charge | null) {
  if (pi.status !== "succeeded" || pi.capture_method !== "manual") return;
  await lockOrderRow(tx, orderId);
  const txns = await tx.orderTransaction.findMany({ where: { orderId, stripePaymentIntentId: pi.id } });
  const auth = txns.find((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS");
  if (!auth) return;
  const captured = txns.filter((t) => t.kind === "CAPTURE" && t.status === "SUCCESS").reduce((s, t) => s + t.amount, 0);
  const missing = pi.amount_received - captured;
  if (missing <= 0) return;
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { currencyCode: true } });
  await tx.orderTransaction.create({
    data: { storeId, orderId, kind: "CAPTURE", status: "SUCCESS", amount: missing, currencyCode: order.currencyCode, gateway: "stripe", formattedGateway: auth.formattedGateway, parentTransactionId: auth.id, stripePaymentIntentId: pi.id, stripeChargeId: charge?.id ?? null, test: auth.test },
  });
  await logOrderEvent(tx, storeId, orderId, "capture", `Captured ${formatMoney(missing, order.currencyCode)} in Stripe`);
  await recomputeOrder(tx, orderId);
}

async function cartForIntent(pi: Stripe.PaymentIntent) {
  const cartId = pi.metadata?.cartId;
  const storeId = pi.metadata?.storeId;
  if (!cartId || !storeId) return null;
  return db.cart.findFirst({ where: { id: cartId, storeId }, include: { order: { select: { id: true } } } });
}

/** A refund created or updated in Stripe: settle our pending refund transaction, or record one made in the Stripe dashboard. */
async function syncRefund(refund: Stripe.Refund) {
  const status = refund.status === "succeeded" ? "SUCCESS" : refund.status === "failed" || refund.status === "canceled" ? "FAILURE" : "PENDING";
  const known = await db.orderTransaction.findUnique({ where: { stripeRefundId: refund.id }, select: { orderId: true } });
  if (known) {
    await db.$transaction(async (tx) => {
      await lockOrderRow(tx, known.orderId);
      // re-read under the lock: refund.updated and charge.refunded can arrive together
      const row = await tx.orderTransaction.findUniqueOrThrow({ where: { stripeRefundId: refund.id } });
      if (row.status === status || row.status === "SUCCESS" || row.status === "FAILURE") return;
      await tx.orderTransaction.update({ where: { id: row.id }, data: { status } });
      if (row.refundId) await settleRefundTotal(tx, row.refundId);
      if (status === "FAILURE") await logOrderEvent(tx, row.storeId, row.orderId, "refund_failed", `A card refund of ${formatMoney(row.amount, row.currencyCode)} failed in Stripe`, { critical: true });
      await recomputeOrder(tx, row.orderId);
    }, TX_OPTIONS);
    return { orderId: known.orderId };
  }
  const piId = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  // refunds created by our admin carry metadata.refundId; the admin request may have died before it
  // stored Stripe's refund id, so match the row it created and let Stripe settle it
  const meta = refund.metadata ?? {};
  if (meta.refundId) {
    const refundId = meta.refundId;
    const parentFilter = meta.parentTransactionId ? { parentTransactionId: meta.parentTransactionId } : {};
    const row = await db.orderTransaction.findFirst({
      where: { refundId, kind: "REFUND", stripeRefundId: null, stripePaymentIntentId: piId ?? undefined, ...parentFilter },
      select: { orderId: true },
    });
    if (!row) return { orderId: meta.orderId ?? null };
    await db.$transaction(async (tx) => {
      await lockOrderRow(tx, row.orderId);
      const pending = await tx.orderTransaction.findFirst({
        where: { refundId, kind: "REFUND", stripeRefundId: null, stripePaymentIntentId: piId ?? undefined, ...parentFilter },
      });
      if (!pending) return;
      await tx.orderTransaction.update({ where: { id: pending.id }, data: { stripeRefundId: refund.id, status, errorCode: status === "FAILURE" ? pending.errorCode : null, message: status === "FAILURE" ? pending.message : null } });
      await settleRefundTotal(tx, refundId);
      await recomputeOrder(tx, row.orderId);
    }, TX_OPTIONS);
    return { orderId: row.orderId };
  }
  if (!piId || status !== "SUCCESS") return { orderId: null };
  const parent = await db.orderTransaction.findFirst({ where: { stripePaymentIntentId: piId, kind: { in: ["SALE", "CAPTURE"] }, status: "SUCCESS" }, orderBy: { createdAt: "asc" } });
  if (!parent) return { orderId: null };
  await db.$transaction(async (tx) => {
    await lockOrderRow(tx, parent.orderId);
    // a refund made in the Stripe dashboard: record it once (stripeRefundId is unique)
    if (await tx.orderTransaction.findUnique({ where: { stripeRefundId: refund.id }, select: { id: true } })) return;
    await tx.orderTransaction.create({
      data: { storeId: parent.storeId, orderId: parent.orderId, kind: "REFUND", status: "SUCCESS", amount: refund.amount, currencyCode: parent.currencyCode, gateway: "stripe", formattedGateway: parent.formattedGateway, parentTransactionId: parent.id, stripePaymentIntentId: piId, stripeRefundId: refund.id, test: parent.test },
    });
    await logOrderEvent(tx, parent.storeId, parent.orderId, "refunded", `A refund of ${formatMoney(refund.amount, parent.currencyCode)} was issued in Stripe. Items were not restocked.`, { critical: true });
    await recomputeOrder(tx, parent.orderId);
  }, TX_OPTIONS);
  return { orderId: parent.orderId };
}

export type WebhookOutcome = { status: "PROCESSED" | "IGNORED"; orderId?: string | null; storeId?: string | null; note?: string };

/** Dispatch one verified Stripe event. Throws on transient failures so Stripe retries. */
export async function handleStripeEvent(event: Stripe.Event): Promise<WebhookOutcome> {
  switch (event.type) {
    case "payment_intent.succeeded":
    case "payment_intent.amount_capturable_updated": {
      const pi = event.data.object;
      if (!pi.metadata?.cartId) return { status: "IGNORED", note: "not a checkout payment" };
      const cart = await cartForIntent(pi);
      if (!cart) return { status: "IGNORED", note: "no cart carries this PaymentIntent" };
      const fresh = await getStripe().paymentIntents.retrieve(pi.id, { expand: ["latest_charge"] });
      const order = await convertStripePayment(fresh);
      return { status: "PROCESSED", orderId: order.orderId, storeId: order.storeId };
    }
    case "payment_intent.payment_failed": {
      const pi = event.data.object;
      const cart = await cartForIntent(pi);
      if (!cart || cart.order || cart.stripePaymentIntentId !== pi.id) return { status: "IGNORED" };
      // the intent returns to requires_payment_method and can still be paid with another card: the stock
      // hold stays until it expires, the checkout changes or the intent is cancelled
      await db.cart.update({ where: { id: cart.id }, data: { stripePaymentIntentStatus: pi.status } });
      return { status: "PROCESSED", storeId: cart.storeId };
    }
    case "payment_intent.canceled": {
      const pi = event.data.object;
      const cart = await cartForIntent(pi);
      if (!cart) return { status: "IGNORED" };
      if (!cart.order) {
        // an intent the checkout replaced (cancelled on a cart change) must not release the new intent's holds
        if (cart.stripePaymentIntentId !== pi.id) return { status: "IGNORED", note: "a replaced intent" };
        await db.$transaction(async (tx) => {
          await releaseCartReservations(tx, cart.storeId, cart.id);
          await releaseCartGiftCardHolds(tx, cart.storeId, cart.id);
        }, TX_OPTIONS);
        await db.cart.update({ where: { id: cart.id }, data: { stripePaymentIntentStatus: pi.status } });
        return { status: "PROCESSED", storeId: cart.storeId };
      }
      // an authorization that lapsed or was voided in Stripe; an intent that never paid this order
      // (replaced by a newer one before payment) has nothing to record
      const orderId = cart.order.id;
      const paidThisOrder = await db.orderTransaction.count({ where: { orderId, stripePaymentIntentId: pi.id } });
      if (!paidThisOrder) return { status: "IGNORED", note: "the intent never paid this order" };
      await db.$transaction(async (tx) => {
        const txns = await tx.orderTransaction.findMany({ where: { orderId, stripePaymentIntentId: pi.id } });
        const auth = txns.find((t) => t.kind === "AUTHORIZATION" && t.status === "SUCCESS");
        if (!auth || txns.some((t) => t.kind === "VOID" && t.parentTransactionId === auth.id && t.status === "SUCCESS")) return;
        const used = txns.filter((t) => t.kind === "CAPTURE" && t.status === "SUCCESS").reduce((s, t) => s + t.amount, 0);
        const left = auth.amount - used;
        if (left <= 0) return;
        await tx.orderTransaction.create({ data: { storeId: cart.storeId, orderId, kind: "VOID", status: "SUCCESS", amount: left, currencyCode: auth.currencyCode, gateway: "stripe", formattedGateway: auth.formattedGateway, parentTransactionId: auth.id, stripePaymentIntentId: pi.id, test: auth.test } });
        await logOrderEvent(tx, cart.storeId, orderId, "void", `The card authorization of ${formatMoney(left, auth.currencyCode)} was cancelled in Stripe`, { critical: true });
        await recomputeOrder(tx, orderId);
      }, TX_OPTIONS);
      return { status: "PROCESSED", orderId, storeId: cart.storeId };
    }
    case "refund.created":
    case "refund.updated":
    case "refund.failed": {
      const r = await syncRefund(event.data.object);
      return { status: r.orderId ? "PROCESSED" : "IGNORED", orderId: r.orderId };
    }
    case "charge.refunded": {
      const charge = event.data.object;
      const refunds = await getStripe().refunds.list({ charge: charge.id, limit: 100 });
      let orderId: string | null = null;
      for (const refund of refunds.data) orderId = (await syncRefund(refund)).orderId ?? orderId;
      return { status: orderId ? "PROCESSED" : "IGNORED", orderId };
    }
    default:
      return { status: "IGNORED", note: `unhandled event type ${event.type}` };
  }
}
