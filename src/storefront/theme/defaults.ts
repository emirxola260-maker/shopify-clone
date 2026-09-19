import type { TemplateData, TemplateKind } from "./types";

export const DEFAULT_THEME = { key: "meridian", version: "1.0.0", name: "Meridian" } as const;

/** Section groups rendered on every page. */
export const DEFAULT_SECTION_GROUPS: Record<"header" | "footer", TemplateData> = {
  header: {
    sections: {
      announcement: {
        type: "announcement-bar",
        settings: {},
        blocks: { a1: { type: "announcement", settings: { text: "Free shipping on orders over $50", link: "/collections/all" } } },
        block_order: ["a1"],
      },
      header: { type: "header", settings: { menu: "main-menu" } },
    },
    order: ["announcement", "header"],
  },
  footer: {
    sections: {
      footer: { type: "footer", settings: { menu: "footer" } },
    },
    order: ["footer"],
  },
};

export const DEFAULT_TEMPLATES: Partial<Record<TemplateKind, TemplateData>> = {
  INDEX: {
    sections: {
      hero: {
        type: "image-banner",
        settings: { heading: "Made to last", text: "Everyday essentials, thoughtfully designed.", button_label: "Shop all", button_link: "/collections/all", height: "large" },
      },
      featured: { type: "featured-collection", settings: { heading: "Featured products", collection: "", products_to_show: 8, columns: 4 } },
      story: {
        type: "rich-text",
        settings: { alignment: "center" },
        blocks: {
          h: { type: "heading", settings: { text: "Talk about your brand", size: "medium" } },
          t: { type: "text", settings: { text: "Share information about your brand with your customers. Describe a product, make announcements, or welcome customers to your store." } },
        },
        block_order: ["h", "t"],
      },
      collections: { type: "collection-list", settings: { heading: "Shop by collection", columns: 3 }, blocks: {}, block_order: [] },
      values: {
        type: "multicolumn",
        settings: { heading: "Why shop with us", columns: 3 },
        blocks: {
          c1: { type: "column", settings: { title: "Free shipping", text: "On every order over $50." } },
          c2: { type: "column", settings: { title: "Easy returns", text: "30 days to change your mind." } },
          c3: { type: "column", settings: { title: "Secure checkout", text: "Your payment details are protected." } },
        },
        block_order: ["c1", "c2", "c3"],
      },
    },
    order: ["hero", "featured", "story", "collections", "values"],
  },
  PRODUCT: {
    sections: {
      main: {
        type: "main-product",
        settings: { media_size: "large" },
        blocks: {
          vendor: { type: "vendor", settings: {} },
          title: { type: "title", settings: {} },
          price: { type: "price", settings: {} },
          picker: { type: "variant_picker", settings: { style: "buttons" } },
          qty: { type: "quantity_selector", settings: {} },
          buy: { type: "buy_buttons", settings: {} },
          desc: { type: "description", settings: {} },
          ship: { type: "collapsible_tab", settings: { heading: "Shipping & returns", content: "Orders ship within 2 business days. Returns accepted within 30 days." } },
        },
        block_order: ["vendor", "title", "price", "picker", "qty", "buy", "desc", "ship"],
      },
      recommendations: { type: "product-recommendations", settings: { heading: "You may also like", products_to_show: 4 } },
      // Stores created from here on show reviews; an older store adds the section in the theme
      // editor, because loadPublishedTheme only falls back to these defaults for a template it has
      // no stored row for — and every store gets a row for every template when it is created.
      reviews: { type: "product-reviews", settings: { heading: "Customer reviews", reviews_to_show: 5, show_breakdown: true, show_form: true } },
    },
    order: ["main", "recommendations", "reviews"],
  },
  COLLECTION: {
    sections: {
      banner: { type: "main-collection-banner", settings: { show_description: true, show_image: true } },
      grid: { type: "main-collection-product-grid", settings: { products_per_page: 24, columns: 4, enable_filtering: true, enable_sorting: true } },
    },
    order: ["banner", "grid"],
  },
  LIST_COLLECTIONS: { sections: { main: { type: "main-list-collections", settings: { heading: "Collections" } } }, order: ["main"] },
  SEARCH: { sections: { main: { type: "main-search", settings: { products_per_page: 24 } } }, order: ["main"] },
  CART: { sections: { main: { type: "main-cart", settings: {} } }, order: ["main"] },
  PAGE: { sections: { main: { type: "main-page", settings: {} } }, order: ["main"] },
  BLOG: { sections: { main: { type: "main-blog", settings: { show_heading: true, columns: 3, show_images: true } } }, order: ["main"] },
  ARTICLE: { sections: { main: { type: "main-article", settings: { show_image: true, show_author: true, show_more: true } } }, order: ["main"] },
  // The signed-in account page. Its body is one section, so a merchant can put a banner or rich text
  // above or below their order history without touching code.
  CUSTOMERS_ACCOUNT: { sections: { main: { type: "main-account", settings: {} } }, order: ["main"] },
  PASSWORD: { sections: { main: { type: "main-password", settings: {} } }, order: ["main"] },
  NOT_FOUND: { sections: { main: { type: "main-404", settings: {} } }, order: ["main"] },
};

export const DEFAULT_THEME_SETTINGS = {} as Record<string, unknown>;

/** Default navigation created with every new store. */
export const DEFAULT_MENUS = [
  {
    handle: "main-menu",
    title: "Main menu",
    items: [
      { title: "Home", type: "FRONTPAGE" as const },
      { title: "Catalog", type: "CATALOG" as const },
      { title: "Collections", type: "COLLECTIONS" as const },
    ],
  },
  {
    handle: "footer",
    title: "Footer menu",
    items: [
      { title: "Search", type: "SEARCH" as const },
      { title: "Privacy policy", type: "SHOP_POLICY" as const, url: "PRIVACY_POLICY" },
      { title: "Refund policy", type: "SHOP_POLICY" as const, url: "REFUND_POLICY" },
      { title: "Terms of service", type: "SHOP_POLICY" as const, url: "TERMS_OF_SERVICE" },
    ],
  },
];

/** Starter policy text; merchants are expected to replace it. */
export function defaultPolicies(storeName: string) {
  return [
    {
      type: "PRIVACY_POLICY" as const,
      title: "Privacy policy",
      body: `<p>This privacy policy describes how ${storeName} collects, uses and shares your personal information when you visit or make a purchase from the store.</p><p>We collect the information you provide at checkout (name, address, email, phone) to fulfil your order, communicate with you, and improve our services. We do not sell your personal information.</p>`,
    },
    {
      type: "REFUND_POLICY" as const,
      title: "Refund policy",
      body: `<p>You have 30 days after receiving your item to request a return. Items must be unused, in their original packaging, with proof of purchase.</p><p>Once your return is received and inspected, we will notify you and, if approved, refund your original payment method within 10 business days.</p>`,
    },
    {
      type: "SHIPPING_POLICY" as const,
      title: "Shipping policy",
      body: `<p>Orders are processed within 1–2 business days. Shipping rates and delivery estimates are shown at checkout.</p>`,
    },
    {
      type: "TERMS_OF_SERVICE" as const,
      title: "Terms of service",
      body: `<p>By visiting and purchasing from ${storeName}, you agree to these terms. Prices and availability are subject to change without notice.</p>`,
    },
  ];
}
