import type { NotificationKind } from "@/generated/prisma/client";

/**
 * Every notification the platform knows about (the NotificationKind enum), grouped the way
 * Settings › Notifications lists them. Pure data: the admin pages, the save action and the sender
 * all read it, and it is safe to import from client components.
 *
 * `sent: false` kinds are listed as "Not sent yet" and can't be opened: the app has nothing that
 * sends them. Everything else has an editor at settings/notifications/<slug>.
 */

export const NOTIFICATION_GROUPS = [
  { id: "orders", title: "Order processing" },
  { id: "pickup", title: "Local pickup" },
  { id: "shipping", title: "Shipping" },
  { id: "customer", title: "Customer" },
  { id: "staff", title: "Staff" },
] as const;
export type NotificationGroupId = (typeof NOTIFICATION_GROUPS)[number]["id"];

export const PLACEHOLDERS = {
  shop_name: "Your store's name",
  order_name: "Order number, like #1001",
  customer_first_name: "Customer's first name (empty when unknown)",
  customer_email: "Customer's email address",
  total: "Order or checkout total, with currency",
  refund_amount: "Amount refunded, with currency",
  tracking_company: "Shipping carrier (empty when not added)",
  tracking_number: "Tracking number (empty when not added)",
  location_name: "Pickup location name",
  code: "The one-time login code",
  gift_card_value: "Gift card value, with currency",
  item_count: "Number of items in the cart",
  product_title: "Name of the product a review is about",
  review_rating: "Star rating a review gave, 1 to 5",
  pending_review_count: "How many reviews are waiting to be published, this one included",
} as const;
export type PlaceholderName = keyof typeof PLACEHOLDERS;

/**
 * How a notification is switched off:
 *  - "toggle": with the switch on its settings page
 *  - "always": never; `alwaysReason` says why
 *  - "checkout": in Settings › Checkout (automatic abandoned checkout emails)
 */
export type NotificationControl = "toggle" | "always" | "checkout";

export type NotificationInfo = {
  kind: NotificationKind;
  group: NotificationGroupId;
  title: string;
  description: string;
  sent: boolean;
  audience: "customer" | "staff";
  control: NotificationControl;
  alwaysReason?: string;
  /** subject used when the store hasn't written its own (same placeholder syntax) */
  defaultSubject: string;
  placeholders: readonly PlaceholderName[];
  /** set for emails about an order: "Order confirmation email" → "… was sent to ada@example.com" on its timeline */
  timelineLabel?: string;
};

const ORDER_PLACEHOLDERS = ["shop_name", "order_name", "customer_first_name", "customer_email", "total"] as const;
/** What every email about a shipment can say: the order, plus the carrier and number when there is one. */
const SHIPMENT_PLACEHOLDERS = ["shop_name", "order_name", "customer_first_name", "customer_email", "tracking_company", "tracking_number"] as const;
/** What every email about a pickup can say: the order, plus which of the store's locations it is at. */
const PICKUP_PLACEHOLDERS = ["shop_name", "order_name", "customer_first_name", "customer_email", "location_name"] as const;

export const NOTIFICATIONS: readonly NotificationInfo[] = [
  // ── Order processing ──
  {
    kind: "ORDER_CONFIRMATION",
    group: "orders",
    title: "Order confirmation",
    description: "Sent to the customer after they place an order. Orders paid with a manual method include the payment instructions.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} confirmed",
    placeholders: ORDER_PLACEHOLDERS,
    timelineLabel: "Order confirmation email",
  },
  {
    kind: "DRAFT_ORDER_INVOICE",
    group: "orders",
    title: "Draft order invoice",
    description: "Sent when you email an invoice for a draft order. It links to a secure page where the customer can pay.",
    sent: true,
    audience: "customer",
    control: "always",
    alwaysReason: "It's only sent when you choose to send an invoice, so there's nothing to turn off. A subject typed when sending an invoice is used instead of this one.",
    defaultSubject: "Invoice {{order_name}}",
    placeholders: ["shop_name", "order_name", "customer_email", "total"],
  },
  {
    kind: "ORDER_PAYMENT_PENDING_INSTRUCTIONS",
    group: "orders",
    title: "Payment instructions",
    description: "Not sent as a separate email: payment instructions for manual methods are part of the order confirmation.",
    sent: false,
    audience: "customer",
    control: "toggle",
    defaultSubject: "",
    placeholders: [],
  },
  {
    kind: "ORDER_CANCELLED",
    group: "orders",
    title: "Order cancelled",
    description: "Sent when you cancel an order and choose to notify the customer.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} has been cancelled",
    placeholders: ORDER_PLACEHOLDERS,
    timelineLabel: "Order cancelled email",
  },
  {
    kind: "ORDER_REFUND",
    group: "orders",
    title: "Order refund",
    description: "Sent when you refund an order and choose to notify the customer.",
    sent: true,
    audience: "customer",
    control: "always",
    alwaysReason: "Customers need a record of money returned to them, so it can't be turned off. You can still skip it for a single refund when you issue it.",
    defaultSubject: "Refund notification for order {{order_name}}",
    placeholders: ["shop_name", "order_name", "customer_first_name", "customer_email", "refund_amount"],
    timelineLabel: "Refund email",
  },
  {
    kind: "ORDER_EDITED",
    group: "orders",
    title: "Order edited",
    description: "Sent when you change what's on an order and choose to notify the customer: what was added, what was removed, and what they owe or get back.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} was updated",
    placeholders: ORDER_PLACEHOLDERS,
    timelineLabel: "Order edited email",
  },
  // ── Local pickup ──
  {
    kind: "READY_FOR_PICKUP",
    group: "pickup",
    title: "Ready for pickup",
    description: "Sent when you mark a local pickup order as ready to collect.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} is ready for pickup",
    placeholders: PICKUP_PLACEHOLDERS,
    timelineLabel: "Ready for pickup email",
  },
  {
    kind: "PICKED_UP",
    group: "pickup",
    title: "Order picked up",
    description: "Sent when you mark a local pickup order as collected, as the customer's receipt that it changed hands.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Thanks for collecting order {{order_name}}",
    placeholders: PICKUP_PLACEHOLDERS,
    timelineLabel: "Picked up email",
  },
  // ── Shipping ──
  {
    kind: "SHIPPING_CONFIRMATION",
    group: "shipping",
    title: "Shipping confirmation",
    description: "Sent when items ship, with the tracking number when you add one.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "A shipment from order {{order_name}} is on the way",
    placeholders: SHIPMENT_PLACEHOLDERS,
    timelineLabel: "Shipping confirmation email",
  },
  {
    kind: "SHIPPING_UPDATE",
    group: "shipping",
    title: "Shipping update",
    description: "Sent when you mark a shipment as in transit, so the customer knows it is moving.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "An update on order {{order_name}}",
    placeholders: SHIPMENT_PLACEHOLDERS,
    timelineLabel: "Shipping update email",
  },
  {
    kind: "OUT_FOR_DELIVERY",
    group: "shipping",
    title: "Out for delivery",
    description: "Sent when you mark a shipment as out for delivery, the day it should arrive.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} is out for delivery",
    placeholders: SHIPMENT_PLACEHOLDERS,
    timelineLabel: "Out for delivery email",
  },
  {
    kind: "DELIVERED",
    group: "shipping",
    title: "Delivered",
    description: "Sent when you mark a shipment as delivered, so the customer has a record of when it arrived.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Order {{order_name}} was delivered",
    placeholders: SHIPMENT_PLACEHOLDERS,
    timelineLabel: "Delivered email",
  },
  // ── Customer ──
  {
    kind: "CUSTOMER_LOGIN_CODE",
    group: "customer",
    title: "Customer login code",
    description: "Sent when a customer asks for a one-time code to log in to their account on your store.",
    sent: true,
    audience: "customer",
    control: "always",
    alwaysReason: "Customers can't log in without it, so it can't be turned off.",
    defaultSubject: "{{code}} is your {{shop_name}} login code",
    placeholders: ["shop_name", "code"],
  },
  {
    kind: "ABANDONED_CHECKOUT",
    group: "customer",
    title: "Abandoned checkout",
    description: "Sent to customers who leave checkout before paying, with a link back to their cart.",
    sent: true,
    audience: "customer",
    control: "checkout",
    defaultSubject: "{{shop_name}}: you left items in your cart",
    placeholders: ["shop_name", "customer_email", "item_count"],
  },
  {
    kind: "GIFT_CARD_CREATED",
    group: "customer",
    title: "Gift card created",
    description: "Sent with the code when a gift card is issued to a customer or bought in your store.",
    sent: true,
    audience: "customer",
    control: "always",
    alwaysReason: "It's the only place the customer gets the gift card code, so it can't be turned off.",
    defaultSubject: "Your {{shop_name}} gift card",
    placeholders: ["shop_name", "customer_first_name", "gift_card_value"],
    timelineLabel: "Gift card email",
  },
  {
    kind: "CUSTOMER_WELCOME",
    group: "customer",
    title: "Customer account welcome",
    description: "Sent the first time someone signs in to your store and an account is created for them.",
    sent: true,
    audience: "customer",
    control: "toggle",
    defaultSubject: "Welcome to {{shop_name}}",
    placeholders: ["shop_name", "customer_first_name", "customer_email"],
    // no timelineLabel: an account is not an order, so there is no order timeline to write to
  },
  // ── Staff ──
  {
    kind: "STAFF_NEW_ORDER",
    group: "staff",
    title: "New order",
    description: "Sent to your staff order notification recipients when a new order is placed.",
    sent: true,
    audience: "staff",
    control: "toggle",
    defaultSubject: "[{{shop_name}}] Order {{order_name}} placed by {{customer_email}}",
    placeholders: ["shop_name", "order_name", "customer_email", "total"],
    timelineLabel: "New order notification",
  },
  {
    kind: "STAFF_NEW_REVIEW",
    group: "staff",
    title: "New product review",
    description:
      "Sent to the people who receive your new-order notifications, whenever a shopper writes a review. Reviews are never public until you publish them, so this is how you know one is waiting. At most one an hour: a burst of reviews is one email that says how many are waiting, and the rest are listed as held in your delivery log.",
    sent: true,
    audience: "staff",
    control: "toggle",
    defaultSubject: "[{{shop_name}}] New {{review_rating}}-star review of {{product_title}}",
    placeholders: ["shop_name", "product_title", "review_rating", "pending_review_count"],
    // no timelineLabel: a review is not about an order, so there is no order timeline to write to
  },
  {
    kind: "STAFF_PAYMENT_FAILED",
    group: "staff",
    title: "Payment failed",
    description: "Sent to the people who receive your new-order notifications when a card is declined at checkout, so a sale that nearly happened doesn't pass unnoticed.",
    sent: true,
    audience: "staff",
    control: "toggle",
    defaultSubject: "[{{shop_name}}] A card payment failed at checkout",
    placeholders: ["shop_name", "customer_email", "total"],
    // no timelineLabel: the checkout never became an order, so there is no order timeline
  },
];

/** Kinds the app sends, which are the only ones that can be customized. */
export const SENDABLE_KINDS = [
  "ORDER_CONFIRMATION",
  "DRAFT_ORDER_INVOICE",
  "ORDER_CANCELLED",
  "ORDER_REFUND",
  "ORDER_EDITED",
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "SHIPPING_CONFIRMATION",
  "SHIPPING_UPDATE",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CUSTOMER_LOGIN_CODE",
  "CUSTOMER_WELCOME",
  "ABANDONED_CHECKOUT",
  "GIFT_CARD_CREATED",
  "STAFF_NEW_ORDER",
  "STAFF_NEW_REVIEW",
  "STAFF_PAYMENT_FAILED",
] as const satisfies readonly NotificationKind[];
export type SendableKind = (typeof SENDABLE_KINDS)[number];

/**
 * Delivery progress that has an email, and delivery progress that has not.
 *
 * `addFulfillmentEvent` accepts six statuses; four of them are what the admin's own status menu
 * offers and each has a notification of its own. The other two — an attempted delivery and an
 * outright failure — are recorded on the fulfillment and stay there: the carrier is the one who
 * knows what went wrong and what happens next, and a mail from the store that could only say "we
 * don't know either" is worse than silence. Null is therefore a decision, not a gap; the map is
 * exhaustive over the status union so a seventh status cannot be added without answering this.
 */
export const DELIVERY_EVENT_NOTIFICATION = {
  IN_TRANSIT: "SHIPPING_UPDATE",
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
  DELIVERED: "DELIVERED",
  PICKED_UP: "PICKED_UP",
  ATTEMPTED_DELIVERY: null,
  FAILURE: null,
} as const satisfies Record<string, SendableKind | null>;

/** A delivery status `addFulfillmentEvent` records. */
export type DeliveryEventStatus = keyof typeof DELIVERY_EVENT_NOTIFICATION;
/** The four kinds that share one parameterized template (see DeliveryUpdateEmail). */
export type DeliveryUpdateKind = NonNullable<(typeof DELIVERY_EVENT_NOTIFICATION)[DeliveryEventStatus]>;

const BY_KIND = new Map(NOTIFICATIONS.map((n) => [n.kind, n]));

export function notificationInfo(kind: NotificationKind): NotificationInfo {
  const info = BY_KIND.get(kind);
  if (!info) throw new Error(`Unknown notification ${kind}`);
  return info;
}

export function isSendableKind(kind: string): kind is SendableKind {
  return (SENDABLE_KINDS as readonly string[]).includes(kind);
}

/** URL segment of a notification's settings page: ORDER_CONFIRMATION → "order-confirmation". */
export function notificationSlug(kind: NotificationKind): string {
  return kind.toLowerCase().replace(/_/g, "-");
}

/** The sendable kind a URL segment names, or null. */
export function kindFromSlug(slug: string): SendableKind | null {
  if (!/^[a-z-]{1,64}$/.test(slug)) return null;
  const kind = slug.toUpperCase().replace(/-/g, "_");
  return isSendableKind(kind) ? kind : null;
}

/** Whether the store may turn this notification off from its settings page. */
export function canDisable(kind: NotificationKind): boolean {
  return notificationInfo(kind).control === "toggle";
}

/**
 * How much staff mail a burst of reviews is allowed to become.
 *
 * Reviews arrive from strangers, one email each: `submitReview` arms a STAFF_NEW_REVIEW job inside
 * the review's own transaction, and the storefront form's own limiter lets through far more reviews
 * a minute than anybody wants emails an hour. So the send spends a window instead (see
 * `reviewThrottleKey` in ./index.tsx): the first review of a window is mailed and says how many are
 * waiting, and every other one is a SUPPRESSED row in the delivery log naming the throttle. Nothing
 * is held and sent later — the moderation queue is where the held reviews are, and the count in the
 * next email is what points at them.
 */
export const STAFF_REVIEW_EMAILS_PER_WINDOW = 1;
export const STAFF_REVIEW_WINDOW_MS = 3_600_000;

export const SUBJECT_MAX = 200;
export const INTRO_MAX = 2000;
/** Test sends allowed per staff member and store in any rolling minute. */
export const TEST_SENDS_PER_MINUTE = 3;
export const TEST_SUBJECT_PREFIX = "[Test] ";
