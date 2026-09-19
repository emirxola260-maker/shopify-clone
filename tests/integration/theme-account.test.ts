import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { installDefaultTheme, loadPublishedTheme } from "@/server/modules/theme";
import { loadDraftTheme, publishDraft, saveDraft } from "@/server/modules/theme/editor";
import { sectionAllowedOn } from "@/server/modules/theme/validate";
import { previewPageData } from "@/server/storefront/preview";
import { SECTION_SCHEMAS } from "@/storefront/sections";
import { DEFAULT_TEMPLATES } from "@/storefront/theme/defaults";
import type { TemplateData } from "@/storefront/theme/types";
import { createTestStore } from "../support/fixtures";

/**
 * The account page as a theme template, against the real database.
 *
 * `CUSTOMERS_ACCOUNT` is the first template kind added since the theme editor was built, so the
 * question this file answers is not "does the JSON round-trip" — every other kind already proves
 * that — but whether the *new* kind is wired the whole way through: the editor can save a draft for
 * it, publishing copies that draft onto the live theme, both reads hand it back in the merchant's
 * order, and the section allowlist puts the account section on the account template and nowhere
 * else. `tests/unit/theme-kinds.test.ts` guards the four places a kind is declared; this guards the
 * path a merchant actually walks.
 */

let storeId = "";
let themeId = "";
let cleanup: (() => Promise<unknown>) | null = null;

/** The default document plus a banner above it: what a merchant does first on a new template. */
const bannerAbove: TemplateData = {
  order: ["welcome", "main"],
  sections: {
    welcome: { type: "image-banner", settings: { heading: "Welcome back", text: "Your orders, in one place.", height: "small", button_link: "/collections/all" } },
    main: { type: "main-account", settings: {} },
  },
};

const typesOf = (doc: TemplateData | undefined) => doc?.order.map((id) => doc.sections[id]?.type) ?? [];

beforeAll(async () => {
  const fixture = await createTestStore("Theme account store");
  storeId = fixture.store.id;
  cleanup = fixture.cleanup;
  const theme = await installDefaultTheme(db, storeId);
  themeId = theme.id;
});

afterAll(async () => {
  await cleanup?.();
});

describe("the account template", () => {
  it("is installed with every new store, holding the account section", () => {
    const template = DEFAULT_TEMPLATES.CUSTOMERS_ACCOUNT;
    expect(template, "a kind with no default document gives the merchant a blank account page").toBeDefined();
    expect(typesOf(template)).toContain("main-account");
  });

  it("gets its own ThemeTemplate row from installDefaultTheme", async () => {
    const row = await db.themeTemplate.findFirst({ where: { themeId, templateType: "CUSTOMERS_ACCOUNT", suffix: "" }, select: { sectionsJson: true, draftJson: true } });
    expect(row, "installDefaultTheme creates one row per DEFAULT_TEMPLATES entry").not.toBeNull();
    expect(typesOf(row?.sectionsJson as unknown as TemplateData)).toContain("main-account");
    expect(row?.draftJson).toBeNull();
  });

  it("saves a draft, keeps it out of the live theme, and publishes it in order", async () => {
    const stored = await saveDraft(storeId, themeId, { kind: "template", template: "CUSTOMERS_ACCOUNT" }, bannerAbove);
    expect(typesOf(stored)).toEqual(["image-banner", "main-account"]);
    expect(stored.sections.welcome.settings.heading).toBe("Welcome back");

    // the editor's preview reads the draft…
    const draftTheme = await loadDraftTheme(storeId, themeId);
    expect(typesOf(draftTheme.templates.CUSTOMERS_ACCOUNT)).toEqual(["image-banner", "main-account"]);
    // …while the storefront still serves what was published
    const before = await loadPublishedTheme(storeId);
    expect(typesOf(before.templates.CUSTOMERS_ACCOUNT)).toEqual(["main-account"]);

    const { changed } = await publishDraft(storeId, themeId);
    expect(changed).toBeGreaterThan(0);

    const after = await loadPublishedTheme(storeId);
    expect(typesOf(after.templates.CUSTOMERS_ACCOUNT)).toEqual(["image-banner", "main-account"]);
    expect(after.templates.CUSTOMERS_ACCOUNT?.sections.welcome.settings.heading).toBe("Welcome back");
    // and the draft is gone, so the next load of the editor shows the published document
    const republished = await loadDraftTheme(storeId, themeId);
    expect(typesOf(republished.templates.CUSTOMERS_ACCOUNT)).toEqual(["image-banner", "main-account"]);
    expect(await db.themeTemplate.count({ where: { themeId, draftJson: { not: Prisma.DbNull } } })).toBe(0);
  });
});

/**
 * What the theme editor's frame draws for this kind.
 *
 * The rest of `previewPageData` shows the merchant their own content. This kind must not: the editor
 * is gated on `content: ["read"]` alone, an account page's content is one customer's order history,
 * and every row carries `statusPageToken` — the bearer credential the public order-status page
 * authenticates on — straight into the preview's hrefs. So the arm invents its rows, and the test
 * that matters is the one that would fail if somebody put `listCustomerOrders` back.
 */
describe("previewing the account template", () => {
  it("draws invented orders, never the store's own", async () => {
    const { page, missing } = await previewPageData(storeId, "CUSTOMERS_ACCOUNT");
    expect(missing, "there is nothing a merchant could add to make this previewable").toBeNull();
    const account = page.account;
    expect(account).toBeDefined();
    expect(account!.total).toBe(account!.orders.length);
    expect(account!.orders.length).toBeGreaterThan(0);
    // the layout job needs a paid row, a fulfilled row and a cancelled one
    expect(account!.orders.some((o) => o.cancelled)).toBe(true);
    expect(account!.orders.some((o) => o.fulfillmentStatus === "FULFILLED")).toBe(true);
    expect(account!.orders.every((o) => o.financialStatusLabel.length > 0 && o.fulfillmentStatusLabel.length > 0)).toBe(true);
    expect(account!.orders.every((o) => o.currencyCode === "USD")).toBe(true);
  });

  it("leaks no real order and no status page token", async () => {
    // a real order of a real customer in this very store, which the preview must not reach for
    const customer = await db.customer.create({ data: { storeId, email: `preview-${Date.now()}@example.com` } });
    const real = await db.order.create({
      data: {
        storeId,
        customerId: customer.id,
        number: 9101,
        name: "#9101",
        email: customer.email,
        currencyCode: "USD",
        financialStatus: "PAID",
        taxesIncluded: false,
        requiresShipping: false,
        totalLineItemsPrice: 4200,
        subtotalPrice: 4200,
        totalDiscounts: 0,
        cartDiscountAmount: 0,
        totalShippingPrice: 0,
        totalTax: 0,
        totalPrice: 4200,
        currentSubtotalPrice: 4200,
        currentTotalDiscounts: 0,
        currentShippingPrice: 0,
        currentTotalTax: 0,
        currentTotalPrice: 4200,
        totalOutstanding: 0,
        processedAt: new Date(),
      },
      select: { id: true, name: true, statusPageToken: true },
    });
    try {
      const { page } = await previewPageData(storeId, "CUSTOMERS_ACCOUNT");
      const orders = page.account!.orders;
      expect(orders.map((o) => o.statusPageToken)).not.toContain(real.statusPageToken);
      expect(orders.map((o) => o.id)).not.toContain(real.id);
      expect(orders.map((o) => o.name)).not.toContain(real.name);
    } finally {
      await db.order.delete({ where: { id: real.id } });
      await db.customer.delete({ where: { id: customer.id } });
    }
  });
});

describe("what a merchant may put on the account template", () => {
  const onAccount = { kind: "template", template: "CUSTOMERS_ACCOUNT" } as const;

  it("accepts the account section and the sections that go anywhere", () => {
    expect(SECTION_SCHEMAS["main-account"], "the account template has no body without its section").toBeDefined();
    expect(sectionAllowedOn(SECTION_SCHEMAS["main-account"], onAccount)).toBe(true);
    expect(sectionAllowedOn(SECTION_SCHEMAS["image-banner"], onAccount)).toBe(true);
    expect(sectionAllowedOn(SECTION_SCHEMAS["rich-text"], onAccount)).toBe(true);
  });

  it("refuses a section whose enabledOn excludes the account template", () => {
    expect(sectionAllowedOn(SECTION_SCHEMAS["main-product"], onAccount)).toBe(false);
    expect(sectionAllowedOn(SECTION_SCHEMAS["main-cart"], onAccount)).toBe(false);
    // and the account section is not a section of every other page either
    expect(sectionAllowedOn(SECTION_SCHEMAS["main-account"], { kind: "template", template: "INDEX" })).toBe(false);
    expect(sectionAllowedOn(SECTION_SCHEMAS["main-account"], { kind: "group", group: "header" })).toBe(false);
  });

  it("drops a refused section on the way into the draft rather than storing it", async () => {
    const smuggled: TemplateData = {
      order: ["main", "product"],
      sections: { main: { type: "main-account", settings: {} }, product: { type: "main-product", settings: {} } },
    };
    const stored = await saveDraft(storeId, themeId, { kind: "template", template: "CUSTOMERS_ACCOUNT" }, smuggled);
    expect(typesOf(stored)).toEqual(["main-account"]);
    await db.themeTemplate.updateMany({ where: { themeId, templateType: "CUSTOMERS_ACCOUNT" }, data: { draftJson: Prisma.DbNull } });
  });
});
