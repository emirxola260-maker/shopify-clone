import "server-only";
import type { CustomerProfile } from "@/server/modules/customers";
import { accountStatusLabel, addressLines, customerDisplayName, customerForLabel, dateLabel, locationLabel, longDateLabel, shortDateLabel, timeLabel } from "@/lib/customers/format";
import { EMAIL_MARKETING_STATES, MARKETING_OPT_IN_LEVELS, type EditableMarketingState, type MarketingOptInLevel } from "@/lib/customers/schemas";
import { provincesFor } from "@/lib/provinces";
import { timelineActorName } from "@/server/modules/staff/actor";
import type { AddressView, ContactView, LastOrderLineView, MarketingView, OrderSummaryView, TimelineEntryView } from "./types";

const CHANNELS: Record<string, string> = { web: "Online Store", draft_order: "Draft Orders", admin: "Admin", pos: "Point of Sale" };
const channelLabel = (sourceName: string) => CHANNELS[sourceName] ?? sourceName.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

type Address = CustomerProfile["customer"]["addresses"][number];

function addressForm(a: Address) {
  const hasList = Boolean(provincesFor(a.countryCode));
  return {
    firstName: a.firstName ?? "",
    lastName: a.lastName ?? "",
    company: a.company ?? "",
    address1: a.address1 ?? "",
    address2: a.address2 ?? "",
    city: a.city ?? "",
    // subdivision code for countries with a list, the free-text region elsewhere
    provinceCode: (hasList ? a.provinceCode : (a.province ?? a.provinceCode)) ?? "",
    countryCode: a.countryCode ?? "",
    zip: a.zip ?? "",
    phone: a.phone ?? "",
  };
}

/** Everything the customer page renders, computed once on the server in the store's time zone. */
export function buildProfileView(profile: CustomerProfile, opts: { handle: string; timeZone: string; now: Date }) {
  const { customer: c, orders } = profile;
  const tz = opts.timeZone;
  const name = customerDisplayName(c);
  const defaultAddress = c.addresses.find((a) => a.id === c.defaultAddressId) ?? null;

  const contact: ContactView = {
    firstName: c.firstName ?? "",
    lastName: c.lastName ?? "",
    email: c.email ?? "",
    phone: c.phone ?? "",
    accountLabel: accountStatusLabel(c),
    verifiedEmail: c.verifiedEmail,
    lastLoginLabel: c.lastLoginAt ? longDateLabel(c.lastLoginAt, tz) : null,
  };

  const marketing: MarketingView = {
    state: c.emailMarketingState,
    optInLevel: c.emailMarketingOptInLevel,
    editableState: (EMAIL_MARKETING_STATES as readonly string[]).includes(c.emailMarketingState) ? (c.emailMarketingState as EditableMarketingState) : "NOT_SUBSCRIBED",
    editableOptInLevel: (MARKETING_OPT_IN_LEVELS as readonly string[]).includes(c.emailMarketingOptInLevel) ? (c.emailMarketingOptInLevel as MarketingOptInLevel) : "UNKNOWN",
    updatedLabel: c.emailMarketingUpdatedAt ? longDateLabel(c.emailMarketingUpdatedAt, tz) : null,
    hasEmail: Boolean(c.email),
    redacted: c.emailMarketingState === "REDACTED",
  };

  // default address first, then the rest oldest first
  const addresses: AddressView[] = [...c.addresses]
    .sort((a, b) => Number(b.id === c.defaultAddressId) - Number(a.id === c.defaultAddressId))
    .map((a) => ({ id: a.id, isDefault: a.id === c.defaultAddressId, lines: addressLines(a), location: locationLabel(a), form: addressForm(a) }));

  const orderViews: OrderSummaryView[] = orders.map((o) => ({
    id: o.id,
    name: o.name,
    href: `/store/${opts.handle}/orders/${o.id}`,
    dateLabel: longDateLabel(o.processedAt, tz),
    channel: channelLabel(o.sourceName),
    financialStatus: o.financialStatus,
    fulfillmentStatus: o.fulfillmentStatus,
    total: o.currentTotalPrice,
    currency: o.currencyCode,
    items: o.lineItems.reduce((s, l) => s + l.currentQuantity, 0) || o.lineItems.reduce((s, l) => s + l.quantity, 0),
    cancelled: Boolean(o.cancelledAt),
    archived: Boolean(o.archivedAt),
  }));

  const lastOrderLines: LastOrderLineView[] = profile.lastOrderLines.map((l) => ({
    id: l.id,
    title: l.title,
    variantTitle: l.variantTitle,
    quantity: l.quantity,
    total: l.discountedTotal,
    imageUrl: l.imageUrl,
  }));

  // timeline: customer events, plus one entry per recent order the customer placed
  const entries: (TimelineEntryView & { at: number })[] = [
    ...profile.events.map((e) => ({
      id: e.id,
      at: e.createdAt.getTime(),
      kind: e.type === "COMMENT" ? ("comment" as const) : ("event" as const),
      message: e.message,
      href: null,
      dateLabel: dateLabel(e.createdAt, tz),
      timeLabel: timeLabel(e.createdAt, tz),
      userName: timelineActorName(e, e.type === "COMMENT"),
      critical: e.criticalAlert,
    })),
    ...orders.map((o) => ({
      id: `order-${o.id}`,
      at: o.createdAt.getTime(),
      kind: "order" as const,
      message: `Placed order ${o.name}`,
      href: `/store/${opts.handle}/orders/${o.id}`,
      dateLabel: dateLabel(o.createdAt, tz),
      timeLabel: timeLabel(o.createdAt, tz),
      userName: null,
      critical: false,
    })),
  ];
  entries.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  const timeline: TimelineEntryView[] = entries.map((e) => ({ id: e.id, kind: e.kind, message: e.message, href: e.href, dateLabel: e.dateLabel, timeLabel: e.timeLabel, userName: e.userName, critical: e.critical }));

  return {
    id: c.id,
    name,
    subtitle: [locationLabel(defaultAddress), customerForLabel(c.createdAt, opts.now)].filter(Boolean).join(" • "),
    contact,
    marketing,
    addresses,
    note: c.note ?? "",
    tags: c.tags,
    taxExempt: c.taxExempt,
    amountSpent: c.amountSpent,
    numberOfOrders: c.numberOfOrders,
    orderCount: profile.orderCount,
    customerSince: shortDateLabel(c.createdAt, tz),
    customerSinceTitle: longDateLabel(c.createdAt, tz),
    orders: orderViews,
    lastOrder: orderViews[0] ?? null,
    lastOrderLines,
    timeline,
    ordersSearchHref: c.email ? `/store/${opts.handle}/orders?q=${encodeURIComponent(c.email)}` : null,
  };
}

export type ProfileView = ReturnType<typeof buildProfileView>;
