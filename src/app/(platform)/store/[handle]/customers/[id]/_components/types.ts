/**
 * Serializable view model of the admin customer page. Built on the server (profile-view.ts) and
 * passed to client components: plain strings, numbers and booleans. Money is integer minor units.
 */
import type { OrderFinancialStatus, OrderFulfillmentStatus } from "@/lib/commerce/order-status";
import type { AddressFormValue, EditableMarketingState, MarketingOptInLevel } from "@/lib/customers/schemas";
import type { MarketingState, OptInLevel } from "@/lib/customers/format";

export type ContactView = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  accountLabel: string;
  verifiedEmail: boolean;
  lastLoginLabel: string | null;
};

export type MarketingView = {
  state: MarketingState;
  optInLevel: OptInLevel;
  /** the state as the edit dialog can set it (REDACTED/INVALID fall back to NOT_SUBSCRIBED) */
  editableState: EditableMarketingState;
  editableOptInLevel: MarketingOptInLevel;
  updatedLabel: string | null;
  hasEmail: boolean;
};

export type AddressView = {
  id: string;
  isDefault: boolean;
  lines: string[];
  location: string;
  form: AddressFormValue;
};

export type OrderSummaryView = {
  id: string;
  name: string;
  href: string;
  dateLabel: string;
  channel: string;
  financialStatus: OrderFinancialStatus;
  fulfillmentStatus: OrderFulfillmentStatus;
  total: number;
  currency: string;
  items: number;
  cancelled: boolean;
  archived: boolean;
};

export type LastOrderLineView = { id: string; title: string; variantTitle: string | null; quantity: number; total: number; imageUrl: string | null };

export type TimelineEntryView = {
  id: string;
  kind: "event" | "comment" | "order";
  message: string;
  /** order entries link to the order */
  href: string | null;
  dateLabel: string;
  timeLabel: string;
  userName: string | null;
  critical: boolean;
};
