import Link from "next/link";
import { cookies } from "next/headers";
import { searchProducts } from "@/server/storefront/queries";
import { getCart } from "@/server/modules/cart";
import { ProductCard, ProductGrid } from "@/storefront/components/product-card";
import { applyMarketToCard } from "@/lib/commerce/markets";
import { CartPage } from "@/storefront/components/cart-page";
import { PasswordForm } from "@/storefront/components/password-form";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import type { SectionDefinition, SectionProps } from "./types";

const searchSchema: SectionSchema = {
  type: "main-search",
  name: "Search results",
  enabledOn: ["SEARCH"],
  settings: [{ id: "products_per_page", type: "range", label: "Results per page", min: 8, max: 48, step: 4, default: 24 }],
};

async function MainSearch({ section, ctx }: SectionProps) {
  const q = ctx.page.search?.q ?? "";
  const page = ctx.page.search?.page ?? 1;
  const perPage = Number(settingValue(searchSchema.settings, section.settings, "products_per_page"));
  const found = q ? await searchProducts(ctx.sf.store.id, q, page, perPage) : { total: 0, products: [] };
  const result = { ...found, products: found.products.map((p) => applyMarketToCard(p, ctx.sf.market)) };
  const pages = Math.ceil(result.total / perPage);
  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-12">
      <h1 className="sf-heading text-center text-[calc(2.25rem*var(--sf-heading-scale))]">Search results</h1>
      <form action={`${ctx.sf.base}/search`} method="get" className="mx-auto mt-6 flex max-w-xl gap-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search"
          aria-label="Search"
          className="h-12 flex-1 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-4"
        />
        <button type="submit" className="sf-button">
          Search
        </button>
      </form>
      {q && (
        <p className="mt-6 text-center text-sm opacity-70">
          {result.total} {result.total === 1 ? "result" : "results"} for “{q}”
        </p>
      )}
      <div className="mt-10">
        {q && result.products.length === 0 ? (
          <p className="text-center opacity-70">No results found. Check the spelling or use a different word.</p>
        ) : (
          <ProductGrid>
            {result.products.map((p) => (
              <ProductCard key={p.id} product={p} base={ctx.sf.base} market={ctx.sf.market} options={ctx.card} />
            ))}
          </ProductGrid>
        )}
      </div>
      {pages > 1 && (
        <nav aria-label="Pagination" className="mt-12 flex justify-center gap-3 text-sm">
          {page > 1 && <Link href={`${ctx.sf.base}/search?q=${encodeURIComponent(q)}&page=${page - 1}`}>← Previous</Link>}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages && <Link href={`${ctx.sf.base}/search?q=${encodeURIComponent(q)}&page=${page + 1}`}>Next →</Link>}
        </nav>
      )}
    </div>
  );
}

const cartSchema: SectionSchema = { type: "main-cart", name: "Cart items", enabledOn: ["CART"], settings: [] };

async function MainCart({ ctx }: SectionProps) {
  const cartId = (await cookies()).get(`cart_${ctx.sf.store.id}`)?.value ?? null;
  const cart = await getCart(ctx.sf.store.id, cartId);
  return (
    <div className="mx-auto max-w-[var(--sf-page-width)] px-5 py-12">
      <CartPage initialCart={cart} />
    </div>
  );
}

const pageSchema: SectionSchema = { type: "main-page", name: "Page", enabledOn: ["PAGE"], settings: [] };

function MainPage({ ctx }: SectionProps) {
  const html = ctx.page.html;
  if (!html) return null;
  return (
    <article className="mx-auto max-w-3xl px-5 py-12">
      <h1 className="sf-heading mb-8 text-[calc(2.5rem*var(--sf-heading-scale))] leading-tight">{html.title}</h1>
      <div className="sf-rte" dangerouslySetInnerHTML={{ __html: html.body }} />
    </article>
  );
}

const notFoundSchema: SectionSchema = { type: "main-404", name: "404 page", enabledOn: ["NOT_FOUND"], settings: [] };

function Main404({ ctx }: SectionProps) {
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center">
      <p className="text-sm uppercase tracking-[0.3em] opacity-60">404</p>
      <h1 className="sf-heading mt-4 text-[calc(2.5rem*var(--sf-heading-scale))]">Page not found</h1>
      <Link href={`${ctx.sf.base}/collections/all`} className="sf-button mt-8">
        Continue shopping
      </Link>
    </div>
  );
}

const passwordSchema: SectionSchema = {
  type: "main-password",
  name: "Password page",
  enabledOn: ["PASSWORD"],
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "Opening soon" },
    { id: "text", type: "textarea", label: "Text", default: "Enter the password to have a look around." },
  ],
};

/** What visitors see while the store is closed: the merchant's own message, and the way in. */
function MainPassword({ section, ctx }: SectionProps) {
  const heading = String(settingValue(passwordSchema.settings, section.settings, "heading") ?? "");
  const text = String(settingValue(passwordSchema.settings, section.settings, "text") ?? "");
  const message = ctx.page.password?.message ?? null;
  return (
    <div className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-5 py-16 text-center">
      <p className="text-sm uppercase tracking-[0.3em] opacity-60">{ctx.sf.store.name}</p>
      <h1 className="sf-heading mt-4 text-[calc(2.5rem*var(--sf-heading-scale))]">{heading}</h1>
      {message ? <p className="mt-4 whitespace-pre-line opacity-75">{message}</p> : text ? <p className="mt-4 opacity-75">{text}</p> : null}
      <PasswordForm storeId={ctx.sf.store.id} base={ctx.sf.base} />
    </div>
  );
}

export const miscSections: Record<string, SectionDefinition> = {
  "main-password": { schema: passwordSchema, Component: MainPassword },
  "main-search": { schema: searchSchema, Component: MainSearch },
  "main-cart": { schema: cartSchema, Component: MainCart },
  "main-page": { schema: pageSchema, Component: MainPage },
  "main-404": { schema: notFoundSchema, Component: Main404 },
};
