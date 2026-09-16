import Link from "next/link";
import { getProductCardsForCollection, listStorefrontCollections } from "@/server/storefront/queries";
import { ProductCard, ProductGrid } from "@/storefront/components/product-card";
import { applyMarketToCard } from "@/lib/commerce/markets";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import { cn } from "@/lib/utils";
import type { RenderContext, SectionDefinition, SectionProps } from "./types";

const linkFor = (ctx: RenderContext, url: unknown) => {
  const u = typeof url === "string" ? url : "";
  if (!u) return null;
  return u.startsWith("/") ? `${ctx.sf.base}${u}` : u;
};

function Container({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mx-auto max-w-[var(--sf-page-width)] px-5", className)}>{children}</div>;
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="sf-heading mb-8 text-[calc(1.75rem*var(--sf-heading-scale))] leading-tight">{children}</h2>;
}

// ───────────── Image banner ─────────────
const imageBannerSchema: SectionSchema = {
  type: "image-banner",
  name: "Image banner",
  settings: [
    { id: "image", type: "image", label: "Image" },
    { id: "heading", type: "text", label: "Heading", default: "Image banner" },
    { id: "text", type: "textarea", label: "Text", default: "Give customers details about the banner image(s) or content on the template." },
    { id: "button_label", type: "text", label: "Button label", default: "Shop all" },
    { id: "button_link", type: "url", label: "Button link", default: "/collections/all" },
    {
      id: "height",
      type: "select",
      label: "Banner height",
      default: "medium",
      options: [
        { value: "small", label: "Small" },
        { value: "medium", label: "Medium" },
        { value: "large", label: "Large" },
      ],
    },
    { id: "overlay", type: "range", label: "Image overlay opacity", min: 0, max: 90, step: 10, unit: "%", default: 30 },
    {
      id: "alignment",
      type: "select",
      label: "Content alignment",
      default: "center",
      options: [
        { value: "left", label: "Left" },
        { value: "center", label: "Center" },
      ],
    },
  ],
  presets: [{ name: "Image banner" }],
};

function ImageBanner({ section, ctx }: SectionProps) {
  const s = (id: string) => settingValue<string | number>(imageBannerSchema.settings, section.settings, id);
  const image = typeof section.settings.image === "string" ? section.settings.image : null;
  const height = { small: "min-h-[320px]", medium: "min-h-[460px]", large: "min-h-[620px]" }[String(s("height"))] ?? "min-h-[460px]";
  const href = linkFor(ctx, s("button_link"));
  const left = s("alignment") === "left";
  return (
    <section className={cn("relative flex items-center overflow-hidden", height, image ? "text-white" : "bg-[var(--sf-muted)]")}>
      {image && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-black" style={{ opacity: Number(s("overlay")) / 100 }} />
        </>
      )}
      <Container className={cn("relative w-full py-16", left ? "text-left" : "text-center")}>
        <div className={cn("max-w-2xl", !left && "mx-auto")}>
          {s("heading") && <h1 className="sf-heading text-[calc(2.5rem*var(--sf-heading-scale))] leading-[1.1] sm:text-[calc(3.5rem*var(--sf-heading-scale))]">{String(s("heading"))}</h1>}
          {s("text") && <p className="mt-4 text-lg opacity-90">{String(s("text"))}</p>}
          {s("button_label") && href && (
            <Link href={href} className={cn("sf-button mt-8", image && "!bg-white !text-black")}>
              {String(s("button_label"))}
            </Link>
          )}
        </div>
      </Container>
    </section>
  );
}

// ───────────── Featured collection ─────────────
const featuredCollectionSchema: SectionSchema = {
  type: "featured-collection",
  name: "Featured collection",
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "Featured collection" },
    { id: "collection", type: "collection", label: "Collection", info: "Leave empty to show the newest products" },
    { id: "products_to_show", type: "range", label: "Maximum products to show", min: 2, max: 24, step: 1, default: 8 },
    { id: "columns", type: "range", label: "Columns on desktop", min: 2, max: 5, step: 1, default: 4 },
    { id: "show_view_all", type: "checkbox", label: "Show “View all” button", default: true },
  ],
  presets: [{ name: "Featured collection" }],
};

async function FeaturedCollection({ section, ctx }: SectionProps) {
  const s = (id: string) => settingValue<string | number | boolean>(featuredCollectionSchema.settings, section.settings, id);
  const collection = typeof section.settings.collection === "string" && section.settings.collection ? section.settings.collection : null;
  const products = (await getProductCardsForCollection(ctx.sf.store.id, collection, Number(s("products_to_show")))).map((p) => applyMarketToCard(p, ctx.sf.market));
  if (products.length === 0) {
    return (
      <Container className="py-16">
        <SectionHeading>{String(s("heading"))}</SectionHeading>
        <p className="opacity-70">Products you add in the admin will appear here.</p>
      </Container>
    );
  }
  return (
    <Container className="py-16">
      <SectionHeading>{String(s("heading"))}</SectionHeading>
      <ProductGrid columns={Number(s("columns"))}>
        {products.map((p) => (
          <ProductCard key={p.id} product={p} base={ctx.sf.base} market={ctx.sf.market} options={ctx.card} />
        ))}
      </ProductGrid>
      {s("show_view_all") && (
        <div className="mt-10 text-center">
          <Link href={`${ctx.sf.base}/collections/${collection && !/^[0-9a-f-]{36}$/.test(collection) ? collection : "all"}`} className="sf-button-secondary">
            View all
          </Link>
        </div>
      )}
    </Container>
  );
}

// ───────────── Collection list ─────────────
const collectionListSchema: SectionSchema = {
  type: "collection-list",
  name: "Collection list",
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "Collections" },
    { id: "columns", type: "range", label: "Columns on desktop", min: 1, max: 5, step: 1, default: 3 },
  ],
  blocks: [{ type: "featured_collection", name: "Collection", settings: [{ id: "collection", type: "collection", label: "Collection" }] }],
  maxBlocks: 15,
  presets: [{ name: "Collection list" }],
};

async function CollectionList({ section, ctx }: SectionProps) {
  const ids = (section.block_order ?? [])
    .map((id) => section.blocks?.[id])
    .filter((b) => b && !b.disabled && typeof b.settings.collection === "string" && b.settings.collection)
    .map((b) => String(b!.settings.collection));
  const collections = (await listStorefrontCollections(ctx.sf.store.id, ids.length ? ids : undefined)).slice(0, ids.length || 6);
  if (collections.length === 0) return null;
  const cols = Number(settingValue(collectionListSchema.settings, section.settings, "columns"));
  return (
    <Container className="py-16">
      <SectionHeading>{String(settingValue(collectionListSchema.settings, section.settings, "heading"))}</SectionHeading>
      <ul className={cn("grid grid-cols-2 gap-4", { 1: "sm:grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-5" }[cols])}>
        {collections.map((c) => (
          <li key={c.id}>
            <Link href={`${ctx.sf.base}/collections/${c.handle}`} className="group block">
              <div className="aspect-square overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.imageUrl && <img src={c.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" />}
              </div>
              <p className="mt-3 flex items-center gap-2">
                <span className="underline-offset-4 group-hover:underline">{c.title}</span>
                <span aria-hidden>→</span>
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Container>
  );
}

// ───────────── Rich text ─────────────
const richTextSchema: SectionSchema = {
  type: "rich-text",
  name: "Rich text",
  settings: [
    {
      id: "alignment",
      type: "select",
      label: "Content alignment",
      default: "center",
      options: [
        { value: "left", label: "Left" },
        { value: "center", label: "Center" },
      ],
    },
  ],
  blocks: [
    {
      type: "heading",
      name: "Heading",
      settings: [
        { id: "text", type: "text", label: "Heading", default: "Talk about your brand" },
        {
          id: "size",
          type: "select",
          label: "Size",
          default: "medium",
          options: [
            { value: "small", label: "Small" },
            { value: "medium", label: "Medium" },
            { value: "large", label: "Large" },
          ],
        },
      ],
    },
    { type: "text", name: "Text", settings: [{ id: "text", type: "richtext", label: "Text", default: "Share information about your brand with your customers." }] },
    {
      type: "button",
      name: "Button",
      settings: [
        { id: "label", type: "text", label: "Label", default: "Button label" },
        { id: "link", type: "url", label: "Link" },
      ],
    },
  ],
  maxBlocks: 6,
  presets: [{ name: "Rich text", blocks: [{ type: "heading" }, { type: "text" }] }],
};

function RichText({ section, ctx }: SectionProps) {
  const center = settingValue(richTextSchema.settings, section.settings, "alignment") !== "left";
  const blocks = (section.block_order ?? []).map((id) => ({ id, block: section.blocks?.[id] })).filter((b) => b.block && !b.block.disabled);
  return (
    <Container className={cn("py-16", center && "text-center")}>
      <div className={cn("max-w-2xl space-y-4", center && "mx-auto")}>
        {blocks.map(({ id, block }) => {
          const b = block!;
          if (b.type === "heading") {
            const size = { small: "text-[calc(1.5rem*var(--sf-heading-scale))]", medium: "text-[calc(2rem*var(--sf-heading-scale))]", large: "text-[calc(2.75rem*var(--sf-heading-scale))]" }[String(b.settings.size ?? "medium")];
            return (
              <h2 key={id} className={cn("sf-heading leading-tight", size)}>
                {String(b.settings.text ?? "")}
              </h2>
            );
          }
          if (b.type === "text") return <p key={id} className="text-lg leading-relaxed opacity-80">{String(b.settings.text ?? "")}</p>;
          if (b.type === "button") {
            const href = linkFor(ctx, b.settings.link);
            return href ? (
              <Link key={id} href={href} className="sf-button">
                {String(b.settings.label ?? "")}
              </Link>
            ) : null;
          }
          return null;
        })}
      </div>
    </Container>
  );
}

// ───────────── Multicolumn ─────────────
const multicolumnSchema: SectionSchema = {
  type: "multicolumn",
  name: "Multicolumn",
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "Multicolumn" },
    { id: "columns", type: "range", label: "Columns on desktop", min: 1, max: 4, step: 1, default: 3 },
  ],
  blocks: [
    {
      type: "column",
      name: "Column",
      settings: [
        { id: "image", type: "image", label: "Image" },
        { id: "title", type: "text", label: "Heading", default: "Column" },
        { id: "text", type: "textarea", label: "Description", default: "Pair text with an image to focus on your chosen product, collection, or blog post." },
        { id: "link_label", type: "text", label: "Link label" },
        { id: "link", type: "url", label: "Link" },
      ],
    },
  ],
  maxBlocks: 12,
  presets: [{ name: "Multicolumn", blocks: [{ type: "column" }, { type: "column" }, { type: "column" }] }],
};

function Multicolumn({ section, ctx }: SectionProps) {
  const cols = Number(settingValue(multicolumnSchema.settings, section.settings, "columns"));
  const heading = String(settingValue(multicolumnSchema.settings, section.settings, "heading") ?? "");
  const blocks = (section.block_order ?? []).map((id) => ({ id, b: section.blocks?.[id] })).filter((x) => x.b && !x.b.disabled);
  return (
    <section className="bg-[var(--sf-muted)] py-16">
      <Container>
        {heading && <SectionHeading>{heading}</SectionHeading>}
        <ul className={cn("grid gap-8", { 1: "sm:grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4" }[cols])}>
          {blocks.map(({ id, b }) => {
            const href = linkFor(ctx, b!.settings.link);
            const image = typeof b!.settings.image === "string" ? b!.settings.image : null;
            return (
              <li key={id} className="space-y-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {image && <img src={image} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-[var(--sf-radius)] object-cover" />}
                <h3 className="sf-heading text-xl">{String(b!.settings.title ?? "")}</h3>
                <p className="opacity-80">{String(b!.settings.text ?? "")}</p>
                {href && Boolean(b!.settings.link_label) && (
                  <Link href={href} className="inline-block text-sm underline underline-offset-4">
                    {String(b!.settings.link_label)}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </Container>
    </section>
  );
}

// ───────────── Image with text ─────────────
const imageWithTextSchema: SectionSchema = {
  type: "image-with-text",
  name: "Image with text",
  settings: [
    { id: "image", type: "image", label: "Image" },
    {
      id: "layout",
      type: "select",
      label: "Desktop image placement",
      default: "image_first",
      options: [
        { value: "image_first", label: "Image first" },
        { value: "text_first", label: "Image second" },
      ],
    },
    { id: "heading", type: "text", label: "Heading", default: "Image with text" },
    { id: "text", type: "textarea", label: "Text", default: "Pair text with an image to focus on your chosen product, collection, or blog post." },
    { id: "button_label", type: "text", label: "Button label", default: "" },
    { id: "button_link", type: "url", label: "Button link" },
  ],
  presets: [{ name: "Image with text" }],
};

function ImageWithText({ section, ctx }: SectionProps) {
  const s = (id: string) => settingValue<string>(imageWithTextSchema.settings, section.settings, id);
  const image = typeof section.settings.image === "string" ? section.settings.image : null;
  const href = linkFor(ctx, s("button_link"));
  return (
    <Container className="grid items-center gap-10 py-16 md:grid-cols-2">
      <div className={cn("aspect-[4/3] overflow-hidden rounded-[var(--sf-radius)] bg-[var(--sf-muted)]", s("layout") === "text_first" && "md:order-2")}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {image && <img src={image} alt="" loading="lazy" className="h-full w-full object-cover" />}
      </div>
      <div className="space-y-4">
        <h2 className="sf-heading text-[calc(2rem*var(--sf-heading-scale))] leading-tight">{s("heading")}</h2>
        <p className="text-lg opacity-80">{s("text")}</p>
        {href && s("button_label") && (
          <Link href={href} className="sf-button">
            {s("button_label")}
          </Link>
        )}
      </div>
    </Container>
  );
}

export const homeSections: Record<string, SectionDefinition> = {
  "image-banner": { schema: imageBannerSchema, Component: ImageBanner },
  "featured-collection": { schema: featuredCollectionSchema, Component: FeaturedCollection },
  "collection-list": { schema: collectionListSchema, Component: CollectionList },
  "rich-text": { schema: richTextSchema, Component: RichText },
  multicolumn: { schema: multicolumnSchema, Component: Multicolumn },
  "image-with-text": { schema: imageWithTextSchema, Component: ImageWithText },
};
