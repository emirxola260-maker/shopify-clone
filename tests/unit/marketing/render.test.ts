import { createElement } from "react";
import { render } from "react-email";
import { describe, expect, it } from "vitest";
import { CampaignEmail } from "@/emails/templates";
import { money } from "@/emails/components";

/**
 * What a campaign email actually contains once react-email has rendered it: the merchant's own
 * markup injected as markup, the featured product with its price, and — in both the HTML and the
 * plain-text pass — the unsubscribe link. The plain-text render over *injected* HTML is the part
 * worth pinning: nothing else in this repo renders a body that React did not compose.
 */

const UNSUBSCRIBE = "https://demo.localhost:3210/unsubscribe/v1.abc.def";

const email = (over: Partial<Parameters<typeof CampaignEmail>[0]> = {}) =>
  createElement(CampaignEmail, {
    storeName: "Bex & Co",
    storeUrl: "https://demo.localhost:3210",
    preheader: "Our spring picks are here",
    bodyHtml: "<p>Hello Ada, here is what is <strong>new</strong> this week.</p>",
    block: {
      kind: "PRODUCT" as const,
      product: { title: "Waxed canvas tote", url: "https://demo.localhost:3210/products/waxed-canvas-tote", imageUrl: null, price: money(4800, "USD"), compareAtPrice: null },
    },
    unsubscribeUrl: UNSUBSCRIBE,
    postalAddress: ["12 Harbour Street", "Springfield IL 62701", "US"],
    ...over,
  });

describe("CampaignEmail", () => {
  it("injects the sanitized body as markup, not as text", async () => {
    const html = await render(email());
    expect(html).toContain("here is what is <strong>new</strong> this week.");
    expect(html).not.toContain("&lt;strong&gt;");
  });

  it("carries the featured product with its formatted price and its link", async () => {
    const html = await render(email());
    expect(html).toContain("Waxed canvas tote");
    expect(html).toContain("$48.00");
    expect(html).toContain("/products/waxed-canvas-tote");
    expect(html).toContain('data-campaign-block="product"');
  });

  it("puts the unsubscribe link and the postal address in the footer, in place of the reply-to line", async () => {
    const html = await render(email());
    expect(html).toContain(UNSUBSCRIBE);
    expect(html).toContain("12 Harbour Street");
    // the transactional footer belongs to mail the reader caused; a campaign replaces it
    expect(html).not.toContain("reply to this email");
  });

  it("escapes the store name in the parts React composes", async () => {
    const html = await render(email({ storeName: "Bex & Co" }));
    expect(html).toContain("Bex &amp; Co");
  });

  it("keeps the body text and the unsubscribe URL in the plain-text version", async () => {
    const text = await render(email(), { plainText: true });
    expect(text).toContain("Hello Ada");
    expect(text).toContain("new this week");
    expect(text).toContain(UNSUBSCRIBE);
  });

  it("renders without a block at all, which is what a deleted product leaves behind", async () => {
    const html = await render(email({ block: null }));
    expect(html).not.toContain("data-campaign-block");
    expect(html).toContain("here is what is <strong>new</strong> this week.");
    expect(html).toContain(UNSUBSCRIBE);
  });

  it("shows a collection block as its name and the products in it", async () => {
    const html = await render(
      email({
        block: {
          kind: "COLLECTION",
          title: "Spring picks",
          url: "https://demo.localhost:3210/collections/spring",
          products: [{ title: "Enamel camp mug", url: "https://demo.localhost:3210/products/mug", imageUrl: null, price: money(1200, "USD"), compareAtPrice: null }],
        },
      }),
    );
    expect(html).toContain("Spring picks");
    expect(html).toContain("Enamel camp mug");
    expect(html).toContain("$12.00");
    expect(html).toContain('data-campaign-block="collection"');
  });
});
