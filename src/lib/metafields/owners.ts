/**
 * Metafield owner types: the resources that can carry custom data, their admin labels and URL
 * slugs, and which staff permission edits their values. Pure.
 */

export const OWNER_TYPES = [
  "PRODUCT",
  "PRODUCTVARIANT",
  "COLLECTION",
  "CUSTOMER",
  "ORDER",
  "DRAFTORDER",
  "PAGE",
  "BLOG",
  "ARTICLE",
  "SHOP",
  "LOCATION",
  "MARKET",
  "DISCOUNT",
] as const;

export type OwnerType = (typeof OWNER_TYPES)[number];

/** Store resource whose write permission edits the owner's metafields (src/server/permissions.ts). */
export type OwnerResource = "products" | "customers" | "orders" | "content" | "settings" | "discounts";

export type OwnerInfo = {
  type: OwnerType;
  /** Plural, as listed under Settings › Custom data. */
  label: string;
  /** Singular, lower case ("product"). */
  singular: string;
  slug: string;
  resource: OwnerResource;
  /**
   * There is an admin page that renders the metafields card for this owner, so a definition here
   * can actually be filled in (the row links to its definitions from Custom data). `false` shows
   * the "Coming later" badge instead and closes the definitions page.
   * `tests/unit/metafield-owner-pages.test.ts` holds the flag to that meaning, page by page.
   */
  available: boolean;
};

/** Owner types listed under Settings › Custom data, in display order. */
export const OWNERS: OwnerInfo[] = [
  { type: "PRODUCT", label: "Products", singular: "product", slug: "products", resource: "products", available: true },
  // a variant is a row in the product form's variant dialog, and a new row has no id until the
  // product is saved, so its card would need save semantics that fight the form's own save bar
  { type: "PRODUCTVARIANT", label: "Variants", singular: "variant", slug: "variants", resource: "products", available: false },
  { type: "COLLECTION", label: "Collections", singular: "collection", slug: "collections", resource: "products", available: true },
  { type: "CUSTOMER", label: "Customers", singular: "customer", slug: "customers", resource: "customers", available: true },
  { type: "ORDER", label: "Orders", singular: "order", slug: "orders", resource: "orders", available: true },
  { type: "DRAFTORDER", label: "Draft orders", singular: "draft order", slug: "draft-orders", resource: "orders", available: true },
  { type: "PAGE", label: "Pages", singular: "page", slug: "pages", resource: "content", available: false },
  { type: "ARTICLE", label: "Blog posts", singular: "blog post", slug: "blog-posts", resource: "content", available: false },
  { type: "LOCATION", label: "Locations", singular: "location", slug: "locations", resource: "settings", available: true },
  { type: "SHOP", label: "Shop", singular: "shop", slug: "shop", resource: "settings", available: true },
];

const RESOURCE: Record<OwnerType, OwnerResource> = {
  PRODUCT: "products",
  PRODUCTVARIANT: "products",
  COLLECTION: "products",
  CUSTOMER: "customers",
  ORDER: "orders",
  DRAFTORDER: "orders",
  PAGE: "content",
  BLOG: "content",
  ARTICLE: "content",
  SHOP: "settings",
  LOCATION: "settings",
  MARKET: "settings",
  DISCOUNT: "discounts",
};

const TYPE_SET = new Set<string>(OWNER_TYPES);
export const isOwnerType = (value: string): value is OwnerType => TYPE_SET.has(value);

/** Permission resource that must allow "write" to change this owner's metafields. */
export const ownerResource = (type: OwnerType): OwnerResource => RESOURCE[type];

export const ownerBySlug = (slug: string): OwnerInfo | null => OWNERS.find((o) => o.slug === slug) ?? null;
export const ownerByType = (type: OwnerType): OwnerInfo | null => OWNERS.find((o) => o.type === type) ?? null;
