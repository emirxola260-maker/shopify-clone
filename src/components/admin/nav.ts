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

export type NavItem = {
  label: string;
  href: string; // relative to /store/{handle}
  icon: LucideIcon;
  children?: { label: string; href: string }[];
};

/** Shopify admin navigation order. */
export const adminNav: NavItem[] = [
  { label: "Home", href: "", icon: Home },
  {
    label: "Orders",
    href: "/orders",
    icon: ShoppingCart,
    children: [
      { label: "Drafts", href: "/orders/drafts" },
      { label: "Abandoned checkouts", href: "/orders/abandoned" },
    ],
  },
  {
    label: "Products",
    href: "/products",
    icon: Package,
    children: [
      { label: "Collections", href: "/products/collections" },
      { label: "Inventory", href: "/products/inventory" },
      { label: "Gift cards", href: "/products/gift-cards" },
    ],
  },
  {
    label: "Customers",
    href: "/customers",
    icon: Users,
    children: [{ label: "Segments", href: "/customers/segments" }],
  },
  {
    label: "Content",
    href: "/content",
    icon: FileText,
    children: [
      { label: "Metaobjects", href: "/content/metaobjects" },
      { label: "Files", href: "/content/files" },
      { label: "Menus", href: "/online-store/navigation" },
    ],
  },
  { label: "Analytics", href: "/analytics", icon: BarChart3, children: [{ label: "Reports", href: "/analytics/reports" }] },
  { label: "Marketing", href: "/marketing", icon: Megaphone },
  { label: "Discounts", href: "/discounts", icon: Tag },
];

export const salesChannels: NavItem[] = [
  {
    label: "Online Store",
    href: "/online-store",
    icon: Store,
    children: [
      { label: "Themes", href: "/online-store/themes" },
      { label: "Blog posts", href: "/online-store/blogs" },
      { label: "Pages", href: "/online-store/pages" },
      { label: "Navigation", href: "/online-store/navigation" },
      { label: "Preferences", href: "/online-store/preferences" },
    ],
  },
];

export const settingsNav: NavItem = { label: "Settings", href: "/settings", icon: Settings };

export const settingsSections = [
  { label: "General", href: "" },
  { label: "Plan", href: "/plan" },
  { label: "Billing", href: "/billing" },
  { label: "Users and permissions", href: "/users" },
  { label: "Payments", href: "/payments" },
  { label: "Checkout", href: "/checkout" },
  { label: "Customer accounts", href: "/customer-accounts" },
  { label: "Shipping and delivery", href: "/shipping" },
  { label: "Taxes and duties", href: "/taxes" },
  { label: "Locations", href: "/locations" },
  { label: "Markets", href: "/markets" },
  { label: "Domains", href: "/domains" },
  { label: "Notifications", href: "/notifications" },
  { label: "Custom data", href: "/custom-data" },
  { label: "Languages", href: "/languages" },
  { label: "Policies", href: "/policies" },
  { label: "Store activity log", href: "/activity" },
];
