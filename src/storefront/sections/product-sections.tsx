import { getRecommendations } from "@/server/storefront/queries";
import { ProductMain, type ProductBlock } from "@/storefront/components/product-main";
import { ProductCard, ProductGrid } from "@/storefront/components/product-card";
import { applyMarketToCard, applyMarketToProduct } from "@/lib/commerce/markets";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import type { SectionDefinition, SectionProps } from "./types";

const mainProductSchema: SectionSchema = {
  type: "main-product",
  name: "Product information",
  enabledOn: ["PRODUCT"],
  settings: [
    {
      id: "media_size",
      type: "select",
      label: "Desktop media width",
      default: "large",
      options: [
        { value: "small", label: "Small" },
        { value: "medium", label: "Medium" },
        { value: "large", label: "Large" },
      ],
    },
  ],
  blocks: [
    { type: "vendor", name: "Vendor", settings: [], limit: 1 },
    { type: "title", name: "Title", settings: [], limit: 1 },
    { type: "price", name: "Price", settings: [], limit: 1 },
    {
      type: "variant_picker",
      name: "Variant picker",
      limit: 1,
      settings: [
        {
          id: "style",
          type: "select",
          label: "Style",
          default: "buttons",
          options: [
            { value: "buttons", label: "Pills" },
            { value: "dropdown", label: "Dropdown" },
          ],
        },
      ],
    },
    { type: "quantity_selector", name: "Quantity selector", settings: [], limit: 1 },
    { type: "buy_buttons", name: "Buy buttons", settings: [], limit: 1 },
    { type: "description", name: "Description", settings: [], limit: 1 },
    {
      type: "collapsible_tab",
      name: "Collapsible row",
      settings: [
        { id: "heading", type: "text", label: "Heading", default: "Collapsible row" },
        { id: "content", type: "richtext", label: "Row content", default: "" },
      ],
    },
    { type: "text", name: "Text", settings: [{ id: "text", type: "text", label: "Text", default: "Text block" }] },
  ],
};

function MainProduct({ section, ctx }: SectionProps) {
  // every variant price the picker can show is this market's money before it reaches the client
  const product = ctx.page.product && applyMarketToProduct(ctx.page.product, ctx.sf.market);
  if (!product) return null;
  const blocks: ProductBlock[] = (section.block_order ?? [])
    .map((id) => ({ id, block: section.blocks?.[id] }))
    .filter((b) => b.block && !b.block.disabled)
    .map(({ id, block }) => ({ id, type: block!.type, settings: block!.settings }));

  // server-rendered block content handed to the client component
  const slots: Record<string, React.ReactNode> = {};
  for (const b of blocks) {
    if (b.type === "description" && product.descriptionHtml) {
      slots[b.id] = <div className="sf-rte" dangerouslySetInnerHTML={{ __html: product.descriptionHtml }} />;
    } else if (b.type === "collapsible_tab") {
      slots[b.id] = (
        <details className="group border-y border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] py-4">
          <summary className="flex cursor-pointer list-none items-center justify-between">
            <span>{String(b.settings.heading ?? "")}</span>
            <span aria-hidden className="transition group-open:rotate-45">+</span>
          </summary>
          <p className="mt-3 text-sm leading-relaxed opacity-80">{String(b.settings.content ?? "")}</p>
        </details>
      );
    } else if (b.type === "text") {
      slots[b.id] = <p className="text-sm opacity-80">{String(b.settings.text ?? "")}</p>;
    }
  }

  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-10">
      <ProductMain product={product} blocks={blocks} slots={slots} mediaSize={settingValue(mainProductSchema.settings, section.settings, "media_size")} />
    </div>
  );
}

const recommendationsSchema: SectionSchema = {
  type: "product-recommendations",
  name: "Related products",
  enabledOn: ["PRODUCT"],
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "You may also like" },
    { id: "products_to_show", type: "range", label: "Maximum products to show", min: 2, max: 10, step: 1, default: 4 },
  ],
};

async function ProductRecommendations({ section, ctx }: SectionProps) {
  const product = ctx.page.product;
  if (!product) return null;
  const limit = Number(settingValue(recommendationsSchema.settings, section.settings, "products_to_show"));
  const products = (await getRecommendations(ctx.sf.store.id, product.id, limit)).map((p) => applyMarketToCard(p, ctx.sf.market));
  if (products.length === 0) return null;
  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-16">
      <h2 className="sf-heading mb-8 text-[calc(1.75rem*var(--sf-heading-scale))]">{String(settingValue(recommendationsSchema.settings, section.settings, "heading"))}</h2>
      <ProductGrid columns={Math.min(limit, 4)}>
        {products.map((p) => (
          <ProductCard key={p.id} product={p} base={ctx.sf.base} market={ctx.sf.market} options={ctx.card} />
        ))}
      </ProductGrid>
    </div>
  );
}

export const productSections: Record<string, SectionDefinition> = {
  "main-product": { schema: mainProductSchema, Component: MainProduct },
  "product-recommendations": { schema: recommendationsSchema, Component: ProductRecommendations },
};
