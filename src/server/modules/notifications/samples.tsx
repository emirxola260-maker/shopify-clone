import "server-only";
import { db } from "@/server/db";
import { platformUrl, storefrontUrl } from "@/lib/hosts";
import { carrierTrackingUrl } from "@/lib/carriers";
import { readCheckoutSettings } from "@/lib/schemas/checkout-settings";
import { money, type EmailOrder } from "@/emails/components";
import {
  AbandonedCheckoutEmail,
  CustomerLoginCodeEmail,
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
} from "@/emails/templates";
import { notificationInfo, type PlaceholderName, type SendableKind } from "./catalog";

/**
 * Made-up data for the notification editor's preview and test emails: the real templates with a
 * sample order, so merchants see exactly what customers get. Nothing here is a real customer.
 */

const SAMPLE = {
  firstName: "Ada",
  email: "ada@example.com",
  orderName: "#1001",
  draftName: "#D12",
  code: "123456",
  giftCardCode: "ABCD EFGH JKLM NPQR",
  trackingCompany: "UPS",
  trackingNumber: "1Z999AA10123456784",
  location: { name: "Main store", address: ["12 Harbour Street", "Springfield IL 62701", "US"], instructions: "Collect from the counter at the back of the shop." },
  review: { rating: 5, title: "Exactly what I wanted", body: "Beautifully made and it arrived faster than I expected. I'd buy it again." },
};

export type SampleNotification = {
  store: { id: string; name: string; email: string; contactEmail: string | null };
  /** who the real email would go to */
  to: string[];
  /** placeholder values this kind accepts, filled with sample data */
  vars: Record<string, string>;
  element: (intro: string | null) => React.ReactElement;
};

export async function sampleNotification(storeId: string, kind: SendableKind): Promise<SampleNotification> {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, include: { organization: { select: { slug: true } } } });
  const url = storefrontUrl(store.organization.slug);
  const base = url.replace(/\/$/, "");
  const currency = store.currencyCode;
  const m = (n: number) => money(n, currency);

  const lines: EmailOrder["lines"] = [
    { title: "Waxed canvas tote", variantTitle: "Olive", quantity: 1, total: 4800, imageUrl: null },
    { title: "Enamel camp mug", variantTitle: null, quantity: 2, total: 2400, imageUrl: null },
  ];
  const subtotal = lines.reduce((s, l) => s + l.total, 0);
  const shipping = 500;
  const order: EmailOrder = {
    storeName: store.name,
    storeUrl: url,
    currency,
    orderName: kind === "DRAFT_ORDER_INVOICE" ? SAMPLE.draftName : SAMPLE.orderName,
    statusUrl: `${base}/account`,
    customerFirstName: SAMPLE.firstName,
    lines,
    subtotal,
    discount: 0,
    shipping,
    shippingTitle: "Standard",
    pickupLocation: kind === "READY_FOR_PICKUP" ? { name: SAMPLE.location.name, address: SAMPLE.location.address } : null,
    tax: 0,
    taxesIncluded: store.taxesIncluded,
    total: subtotal + shipping,
    shippingAddress: kind === "READY_FOR_PICKUP" ? null : [`${SAMPLE.firstName} Lovelace`, "1 Main St", "Springfield IL 62701", "US"],
    paymentMethod: "Card",
    paymentInstructions: null,
  };
  const refund = lines[1];
  // an edit shows both halves at once: something added, something taken off
  const added: EmailOrder["lines"][number] = { title: "Linen tea towel", variantTitle: "Rust", quantity: 1, total: 1600, imageUrl: null };
  const giftCardValue = 5000;

  const all: Record<PlaceholderName, string> = {
    shop_name: store.name,
    order_name: order.orderName,
    customer_first_name: SAMPLE.firstName,
    customer_email: SAMPLE.email,
    total: m(order.total),
    refund_amount: m(refund.total),
    tracking_company: SAMPLE.trackingCompany,
    tracking_number: SAMPLE.trackingNumber,
    location_name: SAMPLE.location.name,
    code: SAMPLE.code,
    gift_card_value: m(giftCardValue),
    item_count: String(lines.reduce((s, l) => s + l.quantity, 0)),
    product_title: lines[0].title,
    review_rating: String(SAMPLE.review.rating),
  };
  const vars = Object.fromEntries(notificationInfo(kind).placeholders.map((p) => [p, all[p]]));
  const staff = readCheckoutSettings(store.checkoutSettings).staffNotificationEmails;
  const sample = (element: (intro: string | null) => React.ReactElement, to: string[] = [SAMPLE.email]): SampleNotification => ({
    store: { id: store.id, name: store.name, email: store.email, contactEmail: store.contactEmail },
    to,
    vars,
    element,
  });

  switch (kind) {
    case "ORDER_CONFIRMATION":
      return sample((intro) => <OrderConfirmationEmail order={order} intro={intro} />);
    case "DRAFT_ORDER_INVOICE":
      return sample((intro) => <DraftOrderInvoiceEmail order={order} payUrl={`${base}/invoices/sample`} message={null} intro={intro} />);
    case "ORDER_CANCELLED":
      return sample((intro) => <OrderCancelledEmail order={order} reason="CUSTOMER" refunded={order.total} intro={intro} />);
    case "ORDER_REFUND":
      return sample((intro) => <RefundEmail order={order} amount={refund.total} items={[refund]} intro={intro} />);
    case "ORDER_EDITED":
      return sample((intro) => <OrderEditedEmail order={order} added={[added]} removed={[refund]} amountDue={added.total} amountRefunded={refund.total} intro={intro} />);
    case "READY_FOR_PICKUP":
      return sample((intro) => <ReadyForPickupEmail order={order} location={SAMPLE.location} intro={intro} />);
    case "SHIPPING_CONFIRMATION":
      return sample((intro) => (
        <ShippingConfirmationEmail
          order={order}
          items={lines}
          tracking={{ company: SAMPLE.trackingCompany, number: SAMPLE.trackingNumber, url: carrierTrackingUrl(SAMPLE.trackingCompany, SAMPLE.trackingNumber) }}
          intro={intro}
        />
      ));
    case "CUSTOMER_LOGIN_CODE":
      return sample((intro) => <CustomerLoginCodeEmail storeName={store.name} storeUrl={url} code={SAMPLE.code} minutes={5} intro={intro} />);
    case "ABANDONED_CHECKOUT":
      return sample((intro) => <AbandonedCheckoutEmail storeName={store.name} storeUrl={url} recoverUrl={`${base}/cart`} lines={lines} currency={currency} intro={intro} />);
    case "GIFT_CARD_CREATED":
      return sample((intro) => (
        <GiftCardCreatedEmail storeName={store.name} storeUrl={url} code={SAMPLE.giftCardCode} value={giftCardValue} currency={currency} expiresOn={null} recipientName={SAMPLE.firstName} senderMessage={null} intro={intro} />
      ));
    case "STAFF_NEW_ORDER":
      return sample((intro) => <StaffNewOrderEmail order={order} adminUrl={platformUrl(`/store/${store.organization.slug}/orders`)} intro={intro} />, staff.length ? staff : [store.email]);
    case "STAFF_NEW_REVIEW":
      return sample(
        (intro) => (
          <StaffNewReviewEmail
            storeName={store.name}
            storeUrl={url}
            productTitle={lines[0].title}
            rating={SAMPLE.review.rating}
            title={SAMPLE.review.title}
            body={SAMPLE.review.body}
            authorName={`${SAMPLE.firstName} Lovelace`}
            verifiedPurchase
            adminUrl={platformUrl(`/store/${store.organization.slug}/products/reviews`)}
            intro={intro}
          />
        ),
        staff.length ? staff : [store.email],
      );
  }
}
