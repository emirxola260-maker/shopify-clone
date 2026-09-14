import "server-only";
import { render } from "react-email";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { platformUrl, storefrontUrl } from "@/lib/hosts";
import { getDraftInvoice } from "@/server/modules/draft-orders";
import { carrierTrackingUrl } from "@/lib/carriers";
import { readCheckoutSettings } from "@/lib/schemas/checkout-settings";
import { decryptGiftCardCode, formatGiftCardCode } from "@/server/modules/gift-cards";
import type { EmailOrder } from "@/emails/components";
import {
  AbandonedCheckoutEmail,
  DraftOrderInvoiceEmail,
  GiftCardCreatedEmail,
  OrderCancelledEmail,
  OrderConfirmationEmail,
  ReadyForPickupEmail,
  RefundEmail,
  ShippingConfirmationEmail,
  StaffNewOrderEmail,
} from "@/emails/templates";

export type EmailKind =
  | "ORDER_CONFIRMATION"
  | "STAFF_NEW_ORDER"
  | "SHIPPING_CONFIRMATION"
  | "READY_FOR_PICKUP"
  | "ORDER_REFUND"
  | "ORDER_CANCELLED"
  | "ABANDONED_CHECKOUT"
  | "DRAFT_ORDER_INVOICE"
  | "GIFT_CARD_CREATED";

export type EmailJobPayload =
  | { kind: "ORDER_CONFIRMATION" | "STAFF_NEW_ORDER" | "ORDER_CANCELLED"; orderId: string }
  | { kind: "SHIPPING_CONFIRMATION" | "READY_FOR_PICKUP"; orderId: string; fulfillmentId: string }
  | { kind: "ORDER_REFUND"; orderId: string; refundId: string }
  | { kind: "ABANDONED_CHECKOUT"; cartId: string }
  | { kind: "DRAFT_ORDER_INVOICE"; draftOrderId: string; to: string; subject?: string; message?: string | null }
  | { kind: "GIFT_CARD_CREATED"; giftCardId: string; to?: string | null };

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

async function loadOrder(orderId: string) {
  return db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      lineItems: { orderBy: { createdAt: "asc" } },
      shippingLines: { include: { pickupLocation: { select: { name: true, address1: true, address2: true, city: true, provinceCode: true, zip: true, countryCode: true } } } },
      shippingAddress: true,
      customer: { select: { firstName: true } },
      transactions: { where: { kind: { in: ["SALE", "AUTHORIZATION"] } }, orderBy: { createdAt: "asc" } },
    },
  });
}

type LoadedOrder = Awaited<ReturnType<typeof loadOrder>>;

async function toEmailOrder(order: LoadedOrder): Promise<EmailOrder> {
  const { store, url } = await storeContext(order.storeId);
  const manual = order.transactions.find((t) => t.manualPaymentGateway && t.status === "PENDING");
  const provider = manual?.paymentProviderId ? await db.paymentProvider.findUnique({ where: { id: manual.paymentProviderId } }) : null;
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

async function deliver(storeId: string, to: string | null | undefined, subject: string, element: React.ReactElement) {
  if (!to) return { skipped: true as const };
  const { store } = await storeContext(storeId);
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
  const from = process.env.EMAIL_FROM?.includes("<") ? process.env.EMAIL_FROM.replace(/^[^<]*/, `${store.name.replace(/[<>"]/g, "")} `) : undefined;
  await sendEmail({ to, subject, html, text, from, replyTo: store.contactEmail ?? store.email });
  return { skipped: false as const };
}

/** Render and send one notification. Called by the SEND_EMAIL job handler. */
export async function sendNotification(payload: EmailJobPayload) {
  switch (payload.kind) {
    case "ORDER_CONFIRMATION": {
      const order = await loadOrder(payload.orderId);
      const data = await toEmailOrder(order);
      return deliver(order.storeId, order.email, `Order ${order.name} confirmed`, <OrderConfirmationEmail order={data} />);
    }
    case "STAFF_NEW_ORDER": {
      const order = await loadOrder(payload.orderId);
      const { store, handle } = await storeContext(order.storeId);
      const { staffNotificationEmails } = readCheckoutSettings(store.checkoutSettings);
      const recipients = staffNotificationEmails.length ? staffNotificationEmails : [store.email];
      const data = await toEmailOrder(order);
      return deliver(order.storeId, recipients.join(","), `[${store.name}] Order ${order.name} placed by ${order.email ?? "a customer"}`, <StaffNewOrderEmail order={data} adminUrl={platformUrl(`/store/${handle}/orders/${order.id}`)} />);
    }
    case "SHIPPING_CONFIRMATION":
    case "READY_FOR_PICKUP": {
      const order = await loadOrder(payload.orderId);
      const fulfillment = await db.fulfillment.findUniqueOrThrow({
        where: { id: payload.fulfillmentId },
        include: { trackingInfo: true, lineItems: { include: { lineItem: true } }, location: true },
      });
      const data = await toEmailOrder(order);
      const items = fulfillment.lineItems.map((fl) => ({ title: fl.lineItem.title, variantTitle: fl.lineItem.variantTitle, quantity: fl.quantity, total: Math.round((fl.lineItem.discountedTotal / fl.lineItem.quantity) * fl.quantity), imageUrl: data.lines.find((l) => l.title === fl.lineItem.title)?.imageUrl ?? null }));
      if (payload.kind === "READY_FOR_PICKUP") {
        const loc = fulfillment.location;
        return deliver(order.storeId, order.email, `Order ${order.name} is ready for pickup`, <ReadyForPickupEmail order={data} location={{ name: loc.name, address: locationLines(loc), instructions: loc.localPickupInstructions }} />);
      }
      const t = fulfillment.trackingInfo[0];
      return deliver(order.storeId, order.email, `A shipment from order ${order.name} is on the way`, <ShippingConfirmationEmail order={data} items={items} tracking={t ? { company: t.company, number: t.number, url: t.url ?? carrierTrackingUrl(t.company, t.number) } : null} />);
    }
    case "ORDER_REFUND": {
      const order = await loadOrder(payload.orderId);
      const refund = await db.refund.findUniqueOrThrow({ where: { id: payload.refundId }, include: { lineItems: { include: { lineItem: true } } } });
      const data = await toEmailOrder(order);
      // with tax-inclusive prices the refunded subtotal already contains its tax (totalTax is the included part)
      const items = refund.lineItems.map((rl) => ({ title: rl.lineItem.title, variantTitle: rl.lineItem.variantTitle, quantity: rl.quantity, total: rl.subtotal + (order.taxesIncluded ? 0 : rl.totalTax), imageUrl: null }));
      return deliver(order.storeId, order.email, `Refund notification for order ${order.name}`, <RefundEmail order={data} amount={refund.totalRefunded} items={items} />);
    }
    case "ORDER_CANCELLED": {
      const order = await loadOrder(payload.orderId);
      const data = await toEmailOrder(order);
      return deliver(order.storeId, order.email, `Order ${order.name} has been cancelled`, <OrderCancelledEmail order={data} reason={order.cancelReason} refunded={order.totalRefunded} />);
    }
    case "ABANDONED_CHECKOUT": {
      const cart = await db.cart.findUniqueOrThrow({
        where: { id: payload.cartId },
        include: { lines: { include: { variant: { include: { product: { select: { title: true } } } } } } },
      });
      if (cart.status !== "ACTIVE" || cart.recoveryEmailState === "SUPPRESSED" || !cart.email) return { skipped: true as const };
      const { store, url } = await storeContext(cart.storeId);
      const lines = cart.lines.map((l) => ({ title: l.variant.product.title, variantTitle: l.variant.title === "Default Title" ? null : l.variant.title, quantity: l.quantity, total: l.variant.price * l.quantity, imageUrl: null }));
      const res = await deliver(cart.storeId, cart.email, `${store.name}: you left items in your cart`, <AbandonedCheckoutEmail storeName={store.name} storeUrl={url} recoverUrl={`${url.replace(/\/$/, "")}/checkouts/recover/${cart.recoveryToken}`} lines={lines} currency={cart.currencyCode} />);
      await db.cart.update({ where: { id: cart.id }, data: { recoveryEmailState: "SENT", recoveryEmailSentAt: new Date() } });
      return res;
    }
    case "DRAFT_ORDER_INVOICE": {
      const draft = await db.draftOrder.findUniqueOrThrow({ where: { id: payload.draftOrderId }, include: { lineItems: { orderBy: { position: "asc" } } } });
      const { store, url } = await storeContext(draft.storeId);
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
      const res = await deliver(draft.storeId, payload.to, payload.subject ?? `Invoice ${draft.name}`, <DraftOrderInvoiceEmail order={data} payUrl={`${url.replace(/\/$/, "")}/invoices/${draft.invoiceToken}`} message={payload.message ?? null} />);
      await db.draftOrder.update({ where: { id: draft.id }, data: { status: draft.status === "COMPLETED" ? "COMPLETED" : "INVOICE_SENT", invoiceSentAt: new Date() } });
      return res;
    }
    case "GIFT_CARD_CREATED": {
      const card = await db.giftCard.findUniqueOrThrow({ where: { id: payload.giftCardId }, include: { customer: { select: { email: true, firstName: true } }, order: { select: { email: true } } } });
      const code = decryptGiftCardCode(card.codeEncrypted);
      if (!code || !card.enabled) return { skipped: true as const };
      const { store, url } = await storeContext(card.storeId);
      const to = payload.to || card.recipientEmail || card.customer?.email || card.order?.email;
      const res = await deliver(
        card.storeId,
        to,
        `Your ${store.name} gift card`,
        <GiftCardCreatedEmail
          storeName={store.name}
          storeUrl={url}
          code={formatGiftCardCode(code)}
          value={card.balance}
          currency={card.currencyCode}
          expiresOn={card.expiresOn ? card.expiresOn.toISOString().slice(0, 10) : null}
          recipientName={card.recipientPreferredName ?? card.customer?.firstName ?? null}
          senderMessage={card.recipientEmail ? card.recipientMessage : null}
        />,
      );
      if (!res.skipped) await db.giftCard.update({ where: { id: card.id }, data: { notificationSentAt: new Date() } });
      return res;
    }
  }
}
