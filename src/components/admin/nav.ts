import {
  BarChart3,
  FileText,
  Home,
  Megaphone,
  Package,
  Settings,
  ShoppingCart,
  Store,
  Tag,
  Users,
  type LucideIcon,
} from "lucide-react";

/** Store resource whose "read" permission a section needs (see src/server/permissions.ts). */
export type NavResource = "products" | "orders" | "customers" | "discounts" | "content" | "analytics" | "settings" | "staff" | "marketing";

export type NavItem = {
  label: string;
  href: string; // relative to /store/{handle}
  icon: LucideIcon;
  /** Hidden from members without this resource's read permission (no resource: always shown). */
  resource?: NavResource;
  children?: { label: string; href: string }[];
};

/** Shopify admin navigation order. */
export const adminNav: NavItem[] = [
  { label: "Home", href: "", icon: Home },
  {
    label: "Orders",
    href: "/orders",
    icon: ShoppingCart,
    resource: "orders",
    children: [
      { label: "Drafts", href: "/orders/drafts" },
      { label: "Returns", href: "/orders/returns" },
      { label: "Abandoned checkouts", href: "/orders/abandoned" },
    ],
  },
  {
    label: "Products",
    href: "/products",
    icon: Package,
    resource: "products",
    children: [
      { label: "Collections", href: "/products/collections" },
      { label: "Inventory", href: "/products/inventory" },
      { label: "Transfers", href: "/products/transfers" },
      { label: "Reviews", href: "/products/reviews" },
      { label: "Gift cards", href: "/products/gift-cards" },
    ],
  },
  {
    label: "Customers",
    href: "/customers",
    icon: Users,
    resource: "customers",
    children: [{ label: "Segments", href: "/customers/segments" }],
  },
  {
    label: "Content",
    href: "/content",
    icon: FileText,
    resource: "content",
    children: [
      { label: "Metaobjects", href: "/content/metaobjects" },
      { label: "Files", href: "/content/files" },
      { label: "Menus", href: "/online-store/navigation" },
    ],
  },
  { label: "Analytics", href: "/analytics", icon: BarChart3, resource: "analytics", children: [{ label: "Reports", href: "/analytics/reports" }] },
  // mailing the whole subscriber list is its own right, not a corner of customers (Phase 7)
  { label: "Marketing", href: "/marketing", icon: Megaphone, resource: "marketing", children: [{ label: "Campaigns", href: "/marketing/campaigns" }] },
  { label: "Discounts", href: "/discounts", icon: Tag, resource: "discounts" },
];

export const salesChannels: NavItem[] = [
  {
    label: "Online Store",
    href: "/online-store",
    icon: Store,
    resource: "content",
    children: [
      { label: "Themes", href: "/online-store/themes" },
      { label: "Blog posts", href: "/online-store/blogs" },
      { label: "Pages", href: "/online-store/pages" },
      { label: "Navigation", href: "/online-store/navigation" },
      { label: "URL redirects", href: "/online-store/redirects" },
      { label: "Preferences", href: "/online-store/preferences" },
    ],
  },
];

/**
 * Settings entry of the sidebar. Shown to members who can read settings or staff; staff-only
 * members land on Users and permissions (the settings pages themselves need settings access).
 */
export const settingsNav: NavItem = { label: "Settings", href: "/settings", icon: Settings, resource: "settings" };
export const STAFF_SETTINGS_HREF = "/settings/users";

export type SettingsSection = { label: string; href: string; resource: NavResource };

/**
 * Settings sub-navigation, relative to /store/{handle}/settings.
 *
 * Every href here — and in `adminNav`, `salesChannels`, `settingsNav` and `STAFF_SETTINGS_HREF`
 * above — has to reach a page that exists: a row for an unbuilt screen is a promise the admin cannot
 * keep, and with the placeholder routes gone a typed URL gets the real 404.
 * tests/unit/admin-nav.test.ts resolves every one of those five against
 * src/app/(platform)/store/[handle]/ so a row can never again be added ahead of its page. The two
 * loose hrefs are in that scan for a reason: they are what the sidebar renders outside the arrays
 * (settings-nav.tsx swaps one for the other for a staff-only member), and they resolve today only
 * because `settingsSections` independently lists "" and "/users".
 */
export const settingsSections: SettingsSection[] = [
  { label: "General", href: "", resource: "settings" },
  { label: "Users and permissions", href: "/users", resource: "staff" },
  { label: "Roles", href: "/roles", resource: "staff" },
  { label: "Payments", href: "/payments", resource: "settings" },
  { label: "Checkout", href: "/checkout", resource: "settings" },
  { label: "Customer accounts", href: "/customer-accounts", resource: "settings" },
  { label: "Shipping and delivery", href: "/shipping", resource: "settings" },
  { label: "Taxes and duties", href: "/taxes", resource: "settings" },
  { label: "Locations", href: "/locations", resource: "settings" },
  { label: "Markets", href: "/markets", resource: "settings" },
  { label: "Domains", href: "/domains", resource: "settings" },
  { label: "Notifications", href: "/notifications", resource: "settings" },
  { label: "Webhooks", href: "/webhooks", resource: "settings" },
  { label: "Apps and API", href: "/apps", resource: "settings" },
  { label: "Custom data", href: "/custom-data", resource: "settings" },
  { label: "Policies", href: "/policies", resource: "settings" },
  { label: "Store activity log", href: "/activity", resource: "settings" },
  // beside the activity log, because the two answer neighbouring questions: what happened, and what
  // is still trying to happen
  { label: "Jobs", href: "/jobs", resource: "settings" },
];
