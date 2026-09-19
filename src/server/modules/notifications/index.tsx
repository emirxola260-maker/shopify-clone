import "server-only";
import { render } from "react-email";
import type { EmailSuppressionReason, NotificationDeliveryStatus, Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { normalizeEmail } from "@/lib/customers/schemas";
import { platformUrl, storefrontUrl } from "@/lib/hosts";
import { PLATFORM_NAME } from "@/lib/brand";
import { UserError } from "@/lib/action";
import { getDraftInvoice } from "@/server/modules/draft-orders";
import { findCustomerIdByEmail } from "@/server/modules/customers/consent";
import { logOrderEvent } from "@/server/modules/orders/core";
import { carrierTrackingUrl } from "@/lib/carriers";
import { readCheckoutSettings } from "@/lib/schemas/checkout-settings";
import { decryptGiftCardCode, formatGiftCardCode } from "@/server/modules/gift-cards";
import { money, type EmailOrder } from "@/emails/components";
import {
  AbandonedCheckoutEmail,
  CustomerLoginCodeEmail,
  CustomerWelcomeEmail,
  DeliveryUpdateEmail,
  DraftOrderInvoiceEmail,
  GiftCardCreatedEmail,
  OrderCancelledEmail,
  OrderConfirmationEmail,
  OrderEditedEmail,
  ReadyForPickupEmail,
  RefundEmail,
  ShippingConfirmationEmail,
  StaffNewOrderEmail,
  StaffNewReviewEmail,
  StaffPaymentFailedEmail,
} from "@/emails/templates";
import { consume } from "@/server/api/rate-limit";
import {
  STAFF_REVIEW_EMAILS_PER_WINDOW,
  STAFF_REVIEW_WINDOW_MS,
  TEST_SENDS_PER_MINUTE,
  TEST_SUBJECT_PREFIX,
  notificationInfo,
  type DeliveryUpdateKind,
  type SendableKind,
} from "./catalog";
import { cleanIntro, cleanSubject, interpolate, type PlaceholderValues } from "./placeholders";
import { suppressedAmong, suppressionReasonText, suppressionStopsSend } from "./suppression";
import { defaultSubject, notificationOverrides, type NotificationOverrides } from "./templates";
import { sampleNotification } from "./samples";
import type { NotificationDraft } from "./validation";

export { notificationOverrides, defaultSubject } from "./templates";

/**
 * Store notifications: every email a store sends to its customers and staff goes through
 * dispatch() below, which
 *  - applies the store's Settings › Notifications overrides (on/off, subject, intro message),
 *  - writes the delivery log (NotificationDelivery): QUEUED before sending, then SENT or FAILED;
 *    SUPPRESSED when the notification is turned off, there is nobody to send it to, or every address
 *    it would go to is on the store's suppression list (./suppression.ts),
 *  - adds "… email was sent to …" to the order's timeline for emails about an order.
 * A transport error is re-thrown so the SEND_EMAIL job retries; a retry of the same job run picks
 * up that run's row again instead of adding another one, and never sends twice once it is SENT.
 */

export type EmailKind = Exclude<SendableKind, "CUSTOMER_LOGIN_CODE">;

export type EmailJobPayload =
  | { kind: "ORDER_CONFIRMATION" | "STAFF_NEW_ORDER" | "ORDER_CANCELLED"; orderId: string }
  | { kind: "SHIPPING_CONFIRMATION" | "READY_FOR_PICKUP"; orderId: string; fulfillmentId: string }
  | { kind: DeliveryUpdateKind; orderId: string; fulfillmentId: string }
  | { kind: "ORDER_REFUND"; orderId: string; refundId: string }
  | { kind: "ORDER_EDITED"; orderId: string; orderEditId: string }
  | { kind: "ABANDONED_CHECKOUT"; cartId: string }
  | { kind: "DRAFT_ORDER_INVOICE"; draftOrderId: string; to: string; subject?: string; message?: string | null }
  | { kind: "GIFT_CARD_CREATED"; giftCardId: string; to?: string | null }
  | { kind: "CUSTOMER_WELCOME"; customerId: string }
  | { kind: "STAFF_NEW_REVIEW"; reviewId: string }
  | { kind: "STAFF_PAYMENT_FAILED"; cartId: string };

/** The job a send runs in: its id and how many times it has been claimed in the current run. */
export type JobRef = { id: string; attempts: number };

type Tx = Prisma.TransactionClient;
type StoreRow = { id: string; name: string; email: string; contactEmail: string | null };

/** One email, ready to go: who it is for, what fills its placeholders and how to render it. */
type Prepared = {
  kind: SendableKind;
  store: StoreRow;
  to: (string | null | undefined)[];
  vars: PlaceholderValues;
  /** a subject chosen for this one email (a draft invoice's, a test's) instead of the store's */
  subject?: string | null;
  element: (intro: string | null) => React.ReactElement;
  refs: { orderId?: string | null; customerId?: string | null; cartId?: string | null };
  /** set when there is nothing to send, with the reason shown in the delivery log */
  skip?: string | null;
  /**
   * A window this kind spends when it actually goes out, and the reason a held one gives.
   *
   * Carried rather than taken in `prepare()` because when a slot is spent decides what it means:
   * taken while the email is being built, a notification the store has switched off, addressed to
   * nobody, or suppressed would spend one and its delivery row would read "held by the throttle"
   * when the store's own setting is what stopped it. `dispatch` takes it last of all the reasons,
   * once it knows the email would otherwise go — and never twice for one job run.
   */
  throttle?: { key: string; limit: number; windowMs: number; reason: string };
  /** values that must never be stored in the delivery log (a login code in its subject) */
  secrets?: string[];
  /** bookkeeping committed together with the SENT row (cart recovery state, draft status…) */
  afterSend?: (tx: Tx) => Promise<unknown>;
};

export type DispatchResult = { status: NotificationDeliveryStatus; deliveryId: string; reason?: string | null };

export const REASON_DISABLED = "Turned off in Settings › Notifications";
export const REASON_NO_RECIPIENT = "No email address to send to";
/**
 * The person this email is about asked to be erased, and was.
 *
 * `redactCustomer` (src/server/modules/customers/mutations.ts) empties the Customer row but keeps
 * every order, `Order.email` included — that address is the store's record of the sale and is not
 * the erasure's to take. Which leaves exactly one hole: every mailer below addresses `Order.email`,
 * so shipping or refunding one of their old orders would still write to the person who asked never
 * to be written to again. Nothing about the order changes; the email is the thing that stops, here,
 * in the one place all of them pass through. Staff mail about the same order is unaffected — it
 * goes to the store, and the store is still entitled to know what it sold.
 */
export const REASON_CUSTOMER_REDACTED = "The customer's personal data was redacted";
/**
 * A new-review email this hour already told the staff there are reviews waiting.
 *
 * Reviews are the one thing a store's own customers can queue email with: the storefront form lets
 * through up to REVIEWS_PER_STORE_PER_MINUTE (src/lib/commerce/reviews.ts) submissions a minute and
 * each arms its own STAFF_NEW_REVIEW job, so a burst is a burst of mail. The window is spent at
 * delivery rather than at the enqueue, because `submitReview` arms the job inside the review's own
 * transaction — a rolled-back review must arm nothing, and a conditional enqueue would trade that
 * property for a saved row. What the held email costs is therefore one SUPPRESSED row instead of
 * silence, and the next email that goes says how many reviews are waiting.
 *
 * Spent last of all the reasons and once per job run (`throttled` below): an email nothing else
 * stopped, so a store that has switched this notification off is told that rather than this, and a
 * retry after a transport failure still sends instead of answering "one already went".
 */
export const REASON_REVIEW_THROTTLED = "Another new-review email was sent within the hour; the review is waiting in your moderation queue and the next email will count it";

/**
 * The limiter window a store's new-review emails share.
 *
 * `review-digest:` is what the key has always been called in the plan; it is a throttle rather than
 * a digest (nothing is held back and re-sent), and the name is kept so the rows in `ApiRateWindow`
 * stay greppable against it.
 */
export const reviewThrottleKey = (storeId: string) => `review-digest:${storeId}`;

/** The skip reason for an email to a customer who has been erased, or null. */
const redactedSkip = (customer: { emailMarketingState: string } | null | undefined) =>
  customer?.emailMarketingState === "REDACTED" ? REASON_CUSTOMER_REDACTED : null;

const addressLines = (a: { firstName: string | null; lastName: string | null; company: string | null; address1: string | null; address2: string | null; city: string | null; provinceCode: string | null; zip: string | null; countryCode: string | null; phone: string | null } | null) =>
  a
    ? [
        [a.firstName, a.lastName].filter(Boolean).join(" "),
        a.company,
        a.address1,
        a.address2,
        [a.city, a.provinceCode, a.zip].filter(Boolean).join(" "),
        a.countryCode,
        a.phone,
      ].filter((x): x is string => Boolean(x && x.trim()))
    : null;

/** A store location's address, laid out like a shipping address (pickup and ready-for-pickup emails). */
const locationLines = (l: { address1: string | null; address2: string | null; city: string | null; provinceCode: string | null; zip: string | null; countryCode: string }) =>
  [l.address1, l.address2, [l.city, l.provinceCode, l.zip].filter(Boolean).join(" "), l.countryCode].filter((x): x is string => Boolean(x && x.trim()));

async function storeContext(storeId: string) {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, include: { organization: { select: { slug: true } } } });
  const url = storefrontUrl(store.organization.slug);
  return { store, handle: store.organization.slug, url };
}
type StoreContext = Awaited<ReturnType<typeof storeContext>>;

async function loadOrder(orderId: string) {
  return db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      lineItems: { orderBy: { createdAt: "asc" } },
      shippingLines: { orderBy: { id: "asc" }, include: { pickupLocation: { select: { name: true, address1: true, address2: true, city: true, provinceCode: true, zip: true, countryCode: true } } } },
      shippingAddress: true,
      customer: { select: { firstName: true, emailMarketingState: true } },
      transactions: { where: { kind: { in: ["SALE", "AUTHORIZATION"] } }, orderBy: { createdAt: "asc" } },
    },
  });
}

type LoadedOrder = Awaited<ReturnType<typeof loadOrder>>;

async function toEmailOrder(order: LoadedOrder, { store, url }: StoreContext): Promise<EmailOrder> {
  const manual = order.transactions.find((t) => t.manualPaymentGateway && t.status === "PENDING");
  const provider = manual?.paymentProviderId ? await db.paymentProvider.findFirst({ where: { id: manual.paymentProviderId, storeId: order.storeId } }) : null;
  const shipping = order.shippingLines[0];
  const pickup = shipping?.deliveryMethodType === "PICK_UP" ? shipping.pickupLocation : null;
  // the checkout's convention: the discount line is item and order discounts; shipping is what was
  // charged after its own discount (order.totalDiscounts counts the shipping discount as well)
  const shippingDiscount = order.shippingLines.reduce((s, l) => s + Math.max(0, l.originalPrice - l.discountedPrice), 0);
  return {
    storeName: store.name,
    storeUrl: url,
    currency: order.currencyCode,
    orderName: order.name,
    statusUrl: `${url.replace(/\/$/, "")}/orders/${order.statusPageToken}`,
    customerFirstName: order.customer?.firstName ?? order.shippingAddress?.firstName ?? null,
    lines: order.lineItems.map((l) => ({ title: l.title, variantTitle: l.variantTitle, quantity: l.quantity, total: l.discountedTotal, originalTotal: l.originalTotal, imageUrl: l.imageUrl && /^https?:/.test(l.imageUrl) ? l.imageUrl : null })),
    subtotal: order.totalLineItemsPrice,
    discount: Math.max(0, order.totalDiscounts - shippingDiscount),
    shipping: order.shippingLines.reduce((s, l) => s + l.discountedPrice, 0),
    shippingTitle: shipping?.title ?? null,
    pickupLocation: pickup ? { name: pickup.name, address: locationLines(pickup) } : null,
    tax: order.totalTax,
    taxesIncluded: order.taxesIncluded,
    total: order.totalPrice,
    shippingAddress: addressLines(order.shippingAddress),
    // "Gift card •••• 7K2P, Cash on Delivery (COD)" when a gift card paid part of it
    paymentMethod: [...new Set(order.transactions.filter((t) => t.status === "SUCCESS" || t.status === "PENDING").map((t) => (t.gateway === "gift_card" ? `Gift card ${t.accountNumber ?? ""}`.trim() : t.formattedGateway)))].join(", ") || null,
    paymentInstructions: manual ? (provider?.instructions || provider?.additionalDetails || "We'll confirm your order when payment is received.") : null,
  };
}

/** Placeholder values every email about an order shares. */
function orderVars(ctx: StoreContext, order: LoadedOrder, data: EmailOrder) {
  return {
    shop_name: ctx.store.name,
    order_name: order.name,
    customer_first_name: data.customerFirstName ?? "",
    customer_email: order.email ?? "",
    total: money(order.totalPrice, order.currencyCode),
  };
}

const storeRow = (s: StoreRow): StoreRow => ({ id: s.id, name: s.name, email: s.email, contactEmail: s.contactEmail });

/**
 * Load everything one queued email needs. Tenant: every related row is read within the entity's own
 * store. Returns `null` when the thing the job was armed for is gone: a SEND_EMAIL job is
 * enqueued inside the transaction that writes its subject, and the subject can be deleted before the
 * queue drains (staff clearing a spam review out of the moderation queue, a draft order deleted
 * before its invoice goes). Throwing there burns all eight attempts over four hours of backoff and
 * lands FAILED for an email nobody wanted; `src/server/modules/campaigns/send.ts` returns quietly
 * for exactly this reason, and so do the subjects here that have a delete path.
 */
async function prepare(payload: EmailJobPayload): Promise<Prepared | null> {
  switch (payload.kind) {
    case "ORDER_CONFIRMATION":
    case "ORDER_CANCELLED":
    case "STAFF_NEW_ORDER": {
      const order = await loadOrder(payload.orderId);
      const ctx = await storeContext(order.storeId);
      const data = await toEmailOrder(order, ctx);
      const refs = { orderId: order.id, customerId: order.customerId };
      const vars = orderVars(ctx, order, data);
      const skip = redactedSkip(order.customer);
      if (payload.kind === "ORDER_CONFIRMATION") {
        return { kind: payload.kind, store: storeRow(ctx.store), to: [order.email], vars, refs, skip, element: (intro) => <OrderConfirmationEmail order={data} intro={intro} /> };
      }
      if (payload.kind === "ORDER_CANCELLED") {
        return { kind: payload.kind, store: storeRow(ctx.store), to: [order.email], vars, refs, skip, element: (intro) => <OrderCancelledEmail order={data} reason={order.cancelReason} refunded={order.totalRefunded} intro={intro} /> };
      }
      const { staffNotificationEmails } = readCheckoutSettings(ctx.store.checkoutSettings);
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: staffNotificationEmails.length ? staffNotificationEmails : [ctx.store.email],
        vars: { ...vars, customer_email: order.email ?? "a customer" },
        refs,
        element: (intro) => <StaffNewOrderEmail order={data} adminUrl={platformUrl(`/store/${ctx.handle}/orders/${order.id}`)} intro={intro} />,
      };
    }
    case "SHIPPING_CONFIRMATION":
    case "READY_FOR_PICKUP":
    // the four delivery-progress kinds load exactly what a shipping confirmation loads, and differ
    // only in which sentences the shared template prints
    case "SHIPPING_UPDATE":
    case "OUT_FOR_DELIVERY":
    case "DELIVERED":
    case "PICKED_UP": {
      const order = await loadOrder(payload.orderId);
      const ctx = await storeContext(order.storeId);
      const fulfillment = await db.fulfillment.findFirstOrThrow({
        where: { id: payload.fulfillmentId, orderId: order.id, storeId: order.storeId },
        include: { trackingInfo: true, lineItems: { include: { lineItem: true } }, location: true },
      });
      const data = await toEmailOrder(order, ctx);
      const refs = { orderId: order.id, customerId: order.customerId };
      const skip = redactedSkip(order.customer);
      const items = fulfillment.lineItems.map((fl) => ({ title: fl.lineItem.title, variantTitle: fl.lineItem.variantTitle, quantity: fl.quantity, total: Math.round((fl.lineItem.discountedTotal / fl.lineItem.quantity) * fl.quantity), imageUrl: data.lines.find((l) => l.title === fl.lineItem.title)?.imageUrl ?? null }));
      const loc = fulfillment.location;
      if (payload.kind === "READY_FOR_PICKUP") {
        return {
          kind: payload.kind,
          store: storeRow(ctx.store),
          to: [order.email],
          vars: { ...orderVars(ctx, order, data), location_name: loc.name },
          refs,
          skip,
          element: (intro) => <ReadyForPickupEmail order={data} location={{ name: loc.name, address: locationLines(loc), instructions: loc.localPickupInstructions }} intro={intro} />,
        };
      }
      const t = fulfillment.trackingInfo[0];
      const tracking = t ? { company: t.company, number: t.number, url: t.url ?? carrierTrackingUrl(t.company, t.number) } : null;
      const shipmentVars = { ...orderVars(ctx, order, data), tracking_company: t?.company ?? "", tracking_number: t?.number ?? "" };
      if (payload.kind === "SHIPPING_CONFIRMATION") {
        return {
          kind: payload.kind,
          store: storeRow(ctx.store),
          to: [order.email],
          vars: shipmentVars,
          refs,
          skip,
          element: (intro) => <ShippingConfirmationEmail order={data} items={items} tracking={tracking} intro={intro} />,
        };
      }
      // whatever is left is one of the four delivery-progress kinds; bound here rather than read
      // inside the closure below, where a parameter's narrowing does not reach
      const kind: DeliveryUpdateKind = payload.kind;
      const pickup = kind === "PICKED_UP";
      const location = pickup ? { name: loc.name, address: locationLines(loc) } : null;
      return {
        kind,
        store: storeRow(ctx.store),
        to: [order.email],
        vars: pickup ? { ...orderVars(ctx, order, data), location_name: loc.name } : shipmentVars,
        refs,
        skip,
        element: (intro) => <DeliveryUpdateEmail order={data} kind={kind} items={items} tracking={tracking} location={location} intro={intro} />,
      };
    }
    case "ORDER_REFUND": {
      const order = await loadOrder(payload.orderId);
      const ctx = await storeContext(order.storeId);
      const refund = await db.refund.findFirstOrThrow({ where: { id: payload.refundId, orderId: order.id, storeId: order.storeId }, include: { lineItems: { include: { lineItem: true } } } });
      const data = await toEmailOrder(order, ctx);
      // with tax-inclusive prices the refunded subtotal already contains its tax (totalTax is the included part)
      const items = refund.lineItems.map((rl) => ({ title: rl.lineItem.title, variantTitle: rl.lineItem.variantTitle, quantity: rl.quantity, total: rl.subtotal + (order.taxesIncluded ? 0 : rl.totalTax), imageUrl: null }));
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: [order.email],
        vars: { ...orderVars(ctx, order, data), refund_amount: money(refund.totalRefunded, order.currencyCode) },
        refs: { orderId: order.id, customerId: order.customerId },
        skip: redactedSkip(order.customer),
        element: (intro) => <RefundEmail order={data} amount={refund.totalRefunded} items={items} intro={intro} />,
      };
    }
    case "ORDER_EDITED": {
      const order = await loadOrder(payload.orderId);
      const ctx = await storeContext(order.storeId);
      const edit = await db.orderEdit.findFirstOrThrow({
        where: { id: payload.orderEditId, orderId: order.id, storeId: order.storeId },
        include: { lineItems: true, refund: { select: { totalRefunded: true, lineItems: { include: { lineItem: true } } } } },
      });
      const data = await toEmailOrder(order, ctx);
      // line totals read like every other email's: what the item costs, before any tax on top
      const added = edit.lineItems.map((l) => ({ title: l.title, variantTitle: l.variantTitle, quantity: l.quantity, total: l.discountedTotal, imageUrl: l.imageUrl && /^https?:/.test(l.imageUrl) ? l.imageUrl : null }));
      /*
       * An edit may also have added POSTAGE, and a `ShippingLine` carries no column saying which
       * edit wrote it — so it is named by the same arithmetic the timeline entry uses (orders/edit.ts):
       * everything the edit added, less what its line items came to. Without this row the email said
       * "$16.00 is still to pay for the items that were added" over a list that came to $9.00, and a
       * postage-only edit said it over no list at all.
       */
      const addedShipping = edit.addedSubtotal - edit.lineItems.reduce((total, l) => total + l.discountedTotal, 0);
      if (addedShipping > 0) added.push({ title: "Shipping", variantTitle: null, quantity: 1, total: addedShipping, imageUrl: null });
      const removed = (edit.refund?.lineItems ?? []).map((rl) => ({ title: rl.lineItem.title, variantTitle: rl.lineItem.variantTitle, quantity: rl.quantity, total: rl.subtotal, imageUrl: null }));
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: [order.email],
        vars: orderVars(ctx, order, data),
        refs: { orderId: order.id, customerId: order.customerId },
        skip: redactedSkip(order.customer),
        element: (intro) => (
          // what this edit added, not the order's whole balance: an order that was already unpaid
          // would otherwise tell the customer every cent of it is new
          <OrderEditedEmail order={data} added={added} removed={removed} amountDue={Math.min(edit.addedTotal, order.totalOutstanding)} amountRefunded={edit.refund?.totalRefunded ?? 0} intro={intro} />
        ),
      };
    }
    case "ABANDONED_CHECKOUT": {
      const cart = await db.cart.findUniqueOrThrow({
        where: { id: payload.cartId },
        include: { lines: { include: { variant: { include: { product: { select: { title: true } } } } } } },
      });
      const ctx = await storeContext(cart.storeId);
      const lines = cart.lines.map((l) => ({ title: l.variant.product.title, variantTitle: l.variant.title === "Default Title" ? null : l.variant.title, quantity: l.quantity, total: l.variant.price * l.quantity, imageUrl: null }));
      const skip = cart.status !== "ACTIVE" ? "The checkout was completed or is no longer active" : cart.recoveryEmailState === "SUPPRESSED" ? "Recovery emails are stopped for this checkout" : null;
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: [cart.email],
        vars: { shop_name: ctx.store.name, customer_email: cart.email ?? "", item_count: String(lines.reduce((s, l) => s + l.quantity, 0)) },
        refs: { cartId: cart.id, customerId: cart.customerId },
        skip,
        element: (intro) => <AbandonedCheckoutEmail storeName={ctx.store.name} storeUrl={ctx.url} recoverUrl={`${ctx.url.replace(/\/$/, "")}/checkouts/recover/${cart.recoveryToken}`} lines={lines} currency={cart.currencyCode} intro={intro} />,
        afterSend: (tx) => tx.cart.update({ where: { id: cart.id }, data: { recoveryEmailState: "SENT", recoveryEmailSentAt: new Date() } }),
      };
    }
    case "DRAFT_ORDER_INVOICE": {
      const draft = await db.draftOrder.findUnique({
        where: { id: payload.draftOrderId },
        include: { lineItems: { orderBy: { position: "asc" } }, customer: { select: { emailMarketingState: true } } },
      });
      // deleted between arming this job and draining it: nothing to invoice, and nothing to retry
      if (!draft) return null;
      const ctx = await storeContext(draft.storeId);
      const { store, url } = ctx;
      // the same pricing the invoice page shows: order discount, shipping and taxes included
      const invoice = await getDraftInvoice(draft.storeId, draft.invoiceToken);
      const priced = invoice && !invoice.completed ? invoice.pricing : null;
      const subtotal = priced?.lineItemsTotal ?? draft.lineItems.reduce((s, l) => s + l.originalUnitPrice * l.quantity, 0);
      const data: EmailOrder = {
        storeName: store.name,
        storeUrl: url,
        currency: draft.currencyCode,
        orderName: draft.name,
        statusUrl: url,
        customerFirstName: null,
        lines: draft.lineItems.map((l) => ({ title: l.title, variantTitle: l.variantTitle, quantity: l.quantity, total: l.originalUnitPrice * l.quantity, imageUrl: null })),
        subtotal,
        discount: priced?.discountAmount ?? 0,
        shipping: priced?.shippingPrice ?? draft.shippingLinePrice ?? 0,
        shippingTitle: draft.shippingLineTitle,
        pickupLocation: null,
        tax: priced?.totalTax ?? 0,
        taxesIncluded: priced?.taxesIncluded ?? store.taxesIncluded,
        total: priced?.totalPrice ?? subtotal + (draft.shippingLinePrice ?? 0),
        shippingAddress: null,
        paymentMethod: null,
        paymentInstructions: null,
      };
      return {
        kind: payload.kind,
        store: storeRow(store),
        to: [payload.to],
        vars: { shop_name: store.name, order_name: draft.name, customer_email: payload.to, total: money(data.total, draft.currencyCode) },
        subject: payload.subject ?? null,
        refs: { customerId: draft.customerId },
        // an invoice is an order to be, and the erasure covers what is not an order yet as much as
        // what is: the address staff would send it to is the one that was taken off the customer
        skip: redactedSkip(draft.customer),
        element: (intro) => <DraftOrderInvoiceEmail order={data} payUrl={`${url.replace(/\/$/, "")}/invoices/${draft.invoiceToken}`} message={payload.message ?? null} intro={intro} />,
        afterSend: (tx) => tx.draftOrder.update({ where: { id: draft.id }, data: { status: draft.status === "COMPLETED" ? "COMPLETED" : "INVOICE_SENT", invoiceSentAt: new Date() } }),
      };
    }
    case "STAFF_NEW_REVIEW": {
      const review = await db.review.findUnique({
        where: { id: payload.reviewId },
        select: { rating: true, title: true, body: true, authorName: true, verifiedPurchase: true, storeId: true, product: { select: { title: true } } },
      });
      // staff deleted it from the moderation queue before the queue drained: there is nobody to tell
      if (!review) return null;
      const ctx = await storeContext(review.storeId);
      // the same recipients STAFF_NEW_ORDER uses, and the same fallback: whoever the store lists for
      // staff notifications, else the store's own address
      const { staffNotificationEmails } = readCheckoutSettings(ctx.store.checkoutSettings);
      // everything still waiting for a decision, this review included — the sentence that makes one
      // email enough for a burst, and the reason the held ones are not lost
      const pending = await db.review.count({ where: { storeId: review.storeId, status: "PENDING" } });
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: staffNotificationEmails.length ? staffNotificationEmails : [ctx.store.email],
        vars: { shop_name: ctx.store.name, product_title: review.product.title, review_rating: String(review.rating), pending_review_count: String(pending) },
        refs: {},
        // the throttle (REASON_REVIEW_THROTTLED above): one slot per store per window, named here
        // and taken by dispatch — a deleted review returned null further up and never reaches it,
        // and neither does an email the store has switched off or addressed to nobody
        throttle: { key: reviewThrottleKey(review.storeId), limit: STAFF_REVIEW_EMAILS_PER_WINDOW, windowMs: STAFF_REVIEW_WINDOW_MS, reason: REASON_REVIEW_THROTTLED },
        element: (intro) => (
          <StaffNewReviewEmail
            storeName={ctx.store.name}
            storeUrl={ctx.url}
            productTitle={review.product.title}
            rating={review.rating}
            title={review.title}
            body={review.body}
            authorName={review.authorName}
            verifiedPurchase={review.verifiedPurchase}
            pendingCount={pending}
            adminUrl={platformUrl(`/store/${ctx.handle}/products/reviews`)}
            intro={intro}
          />
        ),
      };
    }
    case "GIFT_CARD_CREATED": {
      const card = await db.giftCard.findUniqueOrThrow({
        where: { id: payload.giftCardId },
        include: { customer: { select: { email: true, firstName: true, emailMarketingState: true } }, order: { select: { email: true, customer: { select: { emailMarketingState: true } } } } },
      });
      const code = decryptGiftCardCode(card.codeEncrypted);
      const ctx = await storeContext(card.storeId);
      const recipientName = card.recipientPreferredName ?? card.customer?.firstName ?? null;
      // The one mailer whose recipient is not the customer: a card can be addressed to a third
      // party, and that person's mail is none of the buyer's erasure's business. So the redaction
      // check is on the *resolved* address rather than on the buyer — the address only falls through
      // to `Order.email`, which `redactCustomer` deliberately keeps as the record of the sale, when
      // nothing else is left, and that is the one address a redacted customer must never be written
      // to again. A card for someone else still sends; a merchant resending by hand never reaches
      // that address either (`resendGiftCard` refuses to fall through to it).
      const to = payload.to || card.recipientEmail || card.customer?.email || card.order?.email;
      const redactedBuyer = card.customer?.emailMarketingState === "REDACTED" || card.order?.customer?.emailMarketingState === "REDACTED";
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: [to],
        vars: { shop_name: ctx.store.name, customer_first_name: recipientName ?? "", gift_card_value: money(card.balance, card.currencyCode) },
        refs: { orderId: card.orderId, customerId: card.customerId },
        skip: !card.enabled
          ? "The gift card is deactivated"
          : !code
            ? "The gift card code can't be read"
            : redactedBuyer && to && to === card.order?.email
              ? REASON_CUSTOMER_REDACTED
              : null,
        element: (intro) => (
          <GiftCardCreatedEmail
            storeName={ctx.store.name}
            storeUrl={ctx.url}
            code={code ? formatGiftCardCode(code) : ""}
            value={card.balance}
            currency={card.currencyCode}
            expiresOn={card.expiresOn ? card.expiresOn.toISOString().slice(0, 10) : null}
            recipientName={recipientName}
            senderMessage={card.recipientEmail ? card.recipientMessage : null}
            intro={intro}
          />
        ),
        afterSend: (tx) => tx.giftCard.update({ where: { id: card.id }, data: { notificationSentAt: new Date() } }),
      };
    }
    case "CUSTOMER_WELCOME": {
      const customer = await db.customer.findUnique({
        where: { id: payload.customerId },
        select: { id: true, storeId: true, email: true, firstName: true, emailMarketingState: true },
      });
      // staff deleted the account between the sign-in that created it and the queue draining
      if (!customer) return null;
      const ctx = await storeContext(customer.storeId);
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        to: [customer.email],
        vars: { shop_name: ctx.store.name, customer_first_name: customer.firstName ?? "", customer_email: customer.email ?? "" },
        refs: { customerId: customer.id },
        // a redacted customer has no email left, so this is belt and braces — but it is the same
        // sentence in the log either way, and "no address" would read like a bug rather than a rule
        skip: redactedSkip(customer),
        element: (intro) => <CustomerWelcomeEmail storeName={ctx.store.name} storeUrl={ctx.url} accountUrl={`${ctx.url.replace(/\/$/, "")}/account`} firstName={customer.firstName} intro={intro} />,
      };
    }
    case "STAFF_PAYMENT_FAILED": {
      const cart = await db.cart.findUnique({
        where: { id: payload.cartId },
        include: { lines: { include: { variant: { include: { product: { select: { title: true } } } } } }, order: { select: { id: true } } },
      });
      // the cart was swept (retention) before the queue drained: there is nothing left to follow up
      if (!cart) return null;
      const ctx = await storeContext(cart.storeId);
      const lines = cart.lines.map((l) => ({ title: l.variant.product.title, variantTitle: l.variant.title === "Default Title" ? null : l.variant.title, quantity: l.quantity, total: l.variant.price * l.quantity, imageUrl: null }));
      const { staffNotificationEmails } = readCheckoutSettings(ctx.store.checkoutSettings);
      return {
        kind: payload.kind,
        store: storeRow(ctx.store),
        // the same recipients STAFF_NEW_ORDER and STAFF_NEW_REVIEW use, and the same fallback
        to: staffNotificationEmails.length ? staffNotificationEmails : [ctx.store.email],
        vars: { shop_name: ctx.store.name, customer_email: cart.email ?? "a customer", total: money(cart.totalAmount, cart.currencyCode) },
        refs: { cartId: cart.id, customerId: cart.customerId },
        // the buyer paid with another card while the job waited: the sale happened, so the alert
        // about it not happening is noise, and the new-order email has already gone out instead
        skip: cart.order ? "The checkout was paid after the card was declined" : null,
        element: (intro) => (
          <StaffPaymentFailedEmail
            storeName={ctx.store.name}
            storeUrl={ctx.url}
            adminUrl={platformUrl(`/store/${ctx.handle}/orders/abandoned/${cart.id}`)}
            customerEmail={cart.email}
            total={cart.totalAmount}
            currency={cart.currencyCode}
            items={lines}
            intro={intro}
          />
        ),
      };
    }
  }
}

/** "Store name <no-reply@…>" when EMAIL_FROM carries an address, else the transport default. */
function fromHeader(storeName: string) {
  return process.env.EMAIL_FROM?.includes("<") ? process.env.EMAIL_FROM.replace(/^[^<]*/, `${storeName.replace(/[<>"\r\n]/g, "")} `) : undefined;
}

function redact(text: string, secrets: string[] | undefined) {
  return (secrets ?? []).filter(Boolean).reduce((s, secret) => s.split(secret).join("••••••"), text);
}

/**
 * Take this email's throttle slot, or say why it is held — and take it at most once per job run.
 *
 * A send whose transport call fails is retried, and a retry that spent a second slot would come back
 * "another one went within the window" for an email that never went at all: `dispatch` answers
 * SUPPRESSED rather than throwing, the queue reads that as a finished job, and the notification is
 * silently lost. So a job run that already has a delivery row has already spent its slot. That covers
 * the automatic retry (its row is `previous`) and the staff **Retry** button, which resets `attempts`
 * and so looks like a first attempt from everywhere else.
 */
async function throttled(t: NonNullable<Prepared["throttle"]>, storeId: string, job: JobRef | null): Promise<string | null> {
  if (job && (await db.notificationDelivery.findFirst({ where: { storeId, jobId: job.id }, select: { id: true } }))) return null;
  const { allowed } = await consume(t.key, t.limit, t.windowMs);
  return allowed ? null : t.reason;
}

/**
 * Send one prepared email and keep the delivery log. `job` identifies the SEND_EMAIL job run (null
 * outside the queue); `overrides` replaces the store's saved ones (the editor's preview and tests).
 */
async function dispatch(p: Prepared, job: JobRef | null, overrides?: NotificationOverrides): Promise<DispatchResult> {
  const storeId = p.store.id;
  const info = notificationInfo(p.kind);
  const o = overrides ?? (await notificationOverrides(storeId, p.kind, p.vars));
  const subject = cleanSubject(p.subject ?? "") || o.subject || defaultSubject(p.kind, p.vars);
  const addressed = [...new Set(p.to.map((t) => t?.trim()).filter((t): t is string => Boolean(t)))];
  const blocked = p.skip ?? (!o.enabled ? REASON_DISABLED : !addressed.length ? REASON_NO_RECIPIENT : null);

  /*
   * The suppression list, read after the reasons that cost nothing because this one costs a query
   * — and read per address rather than per email, because a staff notification names several and a
   * dead address among them must not silence the rest. Which reasons stop which kinds is
   * `suppressionStopsSend` in suppression.ts; here we only apply it. Only the throttle is asked
   * later than this, because asking it spends something rather than merely reading.
   *
   * When everything this email was addressed to is stopped there is nobody left, and the row says so
   * with the list's own sentence. When only some are, the email goes to the others — and the
   * delivery row still names **every** address the email was for, with the dropped ones and why in
   * its `error`. Writing only the survivors into `recipient` made a partial drop completely silent:
   * the row read SENT, the dead address vanished from the log, and nothing on any screen said that
   * mail to it had stopped.
   */
  const suppressed: Map<string, EmailSuppressionReason> = blocked ? new Map() : await suppressedAmong(storeId, addressed);
  const stopped = new Map<string, EmailSuppressionReason>();
  for (const address of addressed) {
    const reason = suppressed.get(normalizeEmail(address) ?? address);
    if (reason && suppressionStopsSend(p.kind, info.control, reason)) stopped.set(address, reason);
  }
  const recipients = addressed.filter((address) => !stopped.has(address));
  const recipient = addressed.join(", ");
  const firstStopped = [...stopped.values()][0];
  const stopping = blocked ?? (recipients.length || !firstStopped ? null : suppressionReasonText(firstStopped));
  /** What the delivery log says about the addresses this email was for but did not reach. */
  const dropped = recipients.length && stopped.size ? [...stopped].map(([address, why]) => `${address} was not emailed: ${suppressionReasonText(why)}`).join("; ") : null;

  // a retry of this job run continues its row; a new run (first claim, or a job re-armed by its
  // uniqueKey) always starts a new one
  const previous =
    job && job.attempts > 1 ? await db.notificationDelivery.findFirst({ where: { storeId, jobId: job.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true } }) : null;
  if (previous?.status === "SENT") return { status: "SENT", deliveryId: previous.id };

  const reason = stopping ?? (p.throttle ? await throttled(p.throttle, storeId, job) : null);

  const fields = {
    kind: p.kind,
    recipient,
    subject: redact(subject, p.secrets).slice(0, 1000),
    orderId: p.refs.orderId ?? null,
    customerId: p.refs.customerId ?? null,
    cartId: p.refs.cartId ?? null,
    jobId: job?.id ?? null,
  };
  const write = (data: { status: NotificationDeliveryStatus; error: string | null }) =>
    previous
      ? db.notificationDelivery.update({ where: { id: previous.id }, data: { ...fields, ...data, sentAt: null, providerMessageId: null }, select: { id: true } })
      : db.notificationDelivery.create({ data: { storeId, ...fields, ...data }, select: { id: true } });

  if (reason) {
    const row = await write({ status: "SUPPRESSED", error: reason });
    return { status: "SUPPRESSED", deliveryId: row.id, reason };
  }

  const row = await write({ status: "QUEUED", error: dropped?.slice(0, 1000) ?? null });
  let providerMessageId: string | null;
  try {
    const element = p.element(o.intro);
    const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
    const sent = await sendEmail({ to: recipients, subject, html, text, from: fromHeader(p.store.name), replyTo: p.store.contactEmail ?? p.store.email });
    providerMessageId = sent.id ?? null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.notificationDelivery
      .update({ where: { id: row.id }, data: { status: "FAILED", error: message.slice(0, 1000) } })
      .catch((err) => console.error(`[notifications] could not record the failed delivery ${row.id}`, err));
    throw e;
  }

  await db.$transaction(async (tx) => {
    // `error` survives a SENT row on purpose: it is the only record that part of this email's
    // addressees were dropped, and the delivery log renders it under the status either way
    await tx.notificationDelivery.update({ where: { id: row.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId, error: dropped?.slice(0, 1000) ?? null } });
    if (p.refs.orderId && info.timelineLabel) {
      // the timeline names who actually received it, not who it was addressed to
      await logOrderEvent(tx, storeId, p.refs.orderId, "notification_sent", `${info.timelineLabel} was sent to ${recipients.join(", ")}`, { arguments: { kind: p.kind, deliveryId: row.id } });
    }
    await p.afterSend?.(tx);
  });
  return { status: "SENT", deliveryId: row.id };
}

/**
 * The SEND_EMAIL job this send runs in, when the caller didn't say: the one RUNNING job with this
 * exact payload (null when there is none, e.g. a direct call, or more than one to choose from).
 */
async function runningJob(storeId: string, payload: EmailJobPayload): Promise<JobRef | null> {
  const jobs = await db.job.findMany({
    where: { storeId, type: "SEND_EMAIL", status: "RUNNING", payload: { equals: payload as unknown as Prisma.InputJsonValue } },
    select: { id: true, attempts: true },
    take: 2,
  });
  return jobs.length === 1 ? jobs[0] : null;
}

/**
 * Render and send one notification. Called by the SEND_EMAIL job handler; throws when the email
 * couldn't be handed to the transport so the job is retried. Pass the job (id and attempts) when
 * known; without it the running job is looked up by its payload. Returns null when what the job was
 * armed for no longer exists, which is done rather than failed — see `prepare`.
 */
export async function sendNotification(payload: EmailJobPayload, job?: JobRef | null): Promise<DispatchResult | null> {
  const prepared = await prepare(payload);
  if (!prepared) return null;
  return dispatch(prepared, job === undefined ? await runningJob(prepared.store.id, payload) : job);
}

/**
 * The customer login code email (Better Auth's email OTP plugin, src/server/auth.ts). The store's
 * subject and intro apply to sign-in codes; the delivery log never stores the code itself.
 * Throws when the email couldn't be sent, so the customer sees that asking for a code failed.
 */
export async function sendCustomerLoginCode(input: { store: { id: string; name: string; url: string } | null; email: string; code: string; purpose: string; minutes: number }) {
  const storeName = input.store?.name ?? PLATFORM_NAME;
  const storeUrl = input.store?.url ?? process.env.BETTER_AUTH_URL ?? "";
  const vars = { shop_name: storeName, code: input.code };
  const element = (intro: string | null) => <CustomerLoginCodeEmail storeName={storeName} storeUrl={storeUrl} code={input.code} minutes={input.minutes} intro={intro} />;
  // only sign-in codes use the store's subject; other purposes say what the code is for
  const subject = input.purpose === "sign-in" ? null : `${input.code} is your ${storeName} verification code`;

  const store = input.store ? await db.store.findUnique({ where: { id: input.store.id }, select: { id: true, name: true, email: true, contactEmail: true } }) : null;
  if (!store) {
    // not on a store's host (the auth hooks refuse that before we get here): the plain built-in email
    const plain = element(null);
    await sendEmail({ to: input.email, subject: subject ?? defaultSubject("CUSTOMER_LOGIN_CODE", vars), html: await render(plain), text: await render(plain, { plainText: true }) });
    return;
  }
  // whose delivery log row this is: `lower("email") = $1`, the same fold the sign-in itself uses,
  // never `mode: "insensitive"` — ILIKE would file a code sent to `j_hn@…` under the customer
  // `john@…`, which is the wrong person's timeline for a message about signing in
  const customerId = await findCustomerIdByEmail(db, store.id, input.email);
  await dispatch({ kind: "CUSTOMER_LOGIN_CODE", store, to: [input.email], vars, subject, element, refs: { customerId }, secrets: [input.code] }, null);
}

// ───────────── editor: preview and test emails ─────────────

/** The draft's subject and intro filled in with `vars`; an empty subject falls back to the default. */
function resolveDraft(kind: SendableKind, draft: NotificationDraft, vars: PlaceholderValues) {
  return {
    subject: cleanSubject(interpolate(draft.subject, vars)) || defaultSubject(kind, vars),
    intro: cleanIntro(interpolate(cleanIntro(draft.intro) ?? "", vars)),
  };
}

/** The real template rendered with sample data and the editor's (possibly unsaved) subject and intro. */
export async function renderNotificationPreview(storeId: string, kind: SendableKind, draft: NotificationDraft) {
  const sample = await sampleNotification(storeId, kind);
  const { subject, intro } = resolveDraft(kind, draft, sample.vars);
  const html = await render(sample.element(intro));
  return { subject, html, to: sample.to.join(", "), from: sample.store.name };
}

/**
 * Email the sample to `to` (the signed-in staff member) with a "[Test] " subject. Logged like any
 * other email; at most TEST_SENDS_PER_MINUTE per recipient and store in any rolling minute.
 */
export async function sendTestNotification(storeId: string, kind: SendableKind, draft: NotificationDraft, to: string) {
  const recent = await db.notificationDelivery.count({
    where: { storeId, recipient: to, subject: { startsWith: TEST_SUBJECT_PREFIX }, createdAt: { gte: new Date(Date.now() - 60_000) } },
  });
  if (recent >= TEST_SENDS_PER_MINUTE) throw new UserError(`You can send ${TEST_SENDS_PER_MINUTE} test emails a minute. Wait a moment and try again.`);
  const sample = await sampleNotification(storeId, kind);
  const { subject, intro } = resolveDraft(kind, draft, sample.vars);
  return dispatch(
    { kind, store: sample.store, to: [to], vars: sample.vars, subject: `${TEST_SUBJECT_PREFIX}${subject}`, element: sample.element, refs: {} },
    null,
    { enabled: true, subject: null, intro, customized: true },
  );
}

export { listRecentDeliveries, type DeliveryView } from "./deliveries";
export {
  emailSuppression,
  listEmailSuppressions,
  removeCustomerEmailSuppression,
  removeEmailSuppression,
  suppressionReasonText,
  type SuppressionListRow,
  type SuppressionRow,
} from "./suppression";
export { getNotificationTemplate, listNotificationTemplates, NotificationFieldError, revertNotificationTemplate, saveNotificationTemplate } from "./templates";
export { sampleNotification } from "./samples";
