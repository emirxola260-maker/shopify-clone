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
  total: "Order total, with currency",
  refund_amount: "Amount refunded, with currency",
  tracking_company: "Shipping carrier (empty when not added)",
  tracking_number: "Tracking number (empty when not added)",
  location_name: "Pickup location name",
  code: "The one-time login code",
  gift_card_value: "Gift card value, with currency",
  item_count: "Number of items in the cart",
  product_title: "Name of the product a review is about",
  review_rating: "Star rating a review gave, 1 to 5",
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
    placeholders: ["shop_name", "order_name", "customer_first_name", "customer_email", "location_name"],
    timelineLabel: "Ready for pickup email",
  },
  {
    kind: "PICKED_UP",
    group: "pickup",
    title: "Order picked up",
    description: "Not sent yet.",
    sent: false,
    audience: "customer",
    control: "toggle",
    defaultSubject: "",
    placeholders: [],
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
    placeholders: ["shop_name", "order_name", "customer_first_name", "customer_email", "tracking_company", "tracking_number"],
    timelineLabel: "Shipping confirmation email",
  },
  { kind: "SHIPPING_UPDATE", group: "shipping", title: "Shipping update", description: "Not sent yet.", sent: false, audience: "customer", control: "toggle", defaultSubject: "", placeholders: [] },
  { kind: "OUT_FOR_DELIVERY", group: "shipping", title: "Out for delivery", description: "Not sent yet.", sent: false, audience: "customer", control: "toggle", defaultSubject: "", placeholders: [] },
  { kind: "DELIVERED", group: "shipping", title: "Delivered", description: "Not sent yet.", sent: false, audience: "customer", control: "toggle", defaultSubject: "", placeholders: [] },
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
  { kind: "CUSTOMER_WELCOME", group: "customer", title: "Customer account welcome", description: "Not sent yet.", sent: false, audience: "customer", control: "toggle", defaultSubject: "", placeholders: [] },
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
    description: "Sent to the people who receive your new-order notifications, whenever a shopper writes a review. Reviews are never public until you publish them, so this is how you know one is waiting.",
    sent: true,
    audience: "staff",
    control: "toggle",
    defaultSubject: "[{{shop_name}}] New {{review_rating}}-star review of {{product_title}}",
    placeholders: ["shop_name", "product_title", "review_rating"],
    // no timelineLabel: a review is not about an order, so there is no order timeline to write to
  },
  { kind: "STAFF_PAYMENT_FAILED", group: "staff", title: "Payment failed", description: "Not sent yet.", sent: false, audience: "staff", control: "toggle", defaultSubject: "", placeholders: [] },
];

/** Kinds the app sends, which are the only ones that can be customized. */
export const SENDABLE_KINDS = [
  "ORDER_CONFIRMATION",
  "DRAFT_ORDER_INVOICE",
  "ORDER_CANCELLED",
  "ORDER_REFUND",
  "ORDER_EDITED",
  "READY_FOR_PICKUP",
  "SHIPPING_CONFIRMATION",
  "CUSTOMER_LOGIN_CODE",
  "ABANDONED_CHECKOUT",
  "GIFT_CARD_CREATED",
  "STAFF_NEW_ORDER",
  "STAFF_NEW_REVIEW",
] as const satisfies readonly NotificationKind[];
export type SendableKind = (typeof SENDABLE_KINDS)[number];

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

export const SUBJECT_MAX = 200;
export const INTRO_MAX = 2000;
/** Test sends allowed per staff member and store in any rolling minute. */
export const TEST_SENDS_PER_MINUTE = 3;
export const TEST_SUBJECT_PREFIX = "[Test] ";
