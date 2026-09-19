import Link from "next/link";
import { cookies } from "next/headers";
import { searchProducts } from "@/server/storefront/queries";
import { getCart } from "@/server/modules/cart";
import { ProductCard, ProductGrid } from "@/storefront/components/product-card";
import { applyMarketToCard } from "@/lib/commerce/markets";
import { CartPage } from "@/storefront/components/cart-page";
import { PasswordForm } from "@/storefront/components/password-form";
import { cardClass, pillClass } from "@/storefront/account/styles";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { CustomerOrderRow } from "@/server/modules/customer-accounts";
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

const accountSchema: SectionSchema = { type: "main-account", name: "Order history", enabledOn: ["CUSTOMERS_ACCOUNT"], settings: [] };

/** Payment and fulfillment status (a cancelled order says so instead of its fulfillment). */
function OrderStatuses({ order, cell = false }: { order: CustomerOrderRow; cell?: boolean }) {
  const payment = <span className={pillClass}>{order.financialStatusLabel}</span>;
  const fulfillment = order.cancelled ? <span className={cn(pillClass, "text-[var(--sf-sale)]")}>Cancelled</span> : <span className={pillClass}>{order.fulfillmentStatusLabel}</span>;
  if (!cell) {
    return (
      <>
        {payment}
        {fulfillment}
      </>
    );
  }
  return (
    <>
      <td className="px-4 py-4">{payment}</td>
      <td className="px-4 py-4">{fulfillment}</td>
    </>
  );
}

function dateFormat(timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  }
}

/**
 * The body of the signed-in account page: every order of this customer in this store, newest first.
 *
 * Who is signed in is decided by the page (`requireCustomer`), which also reads the orders and puts
 * them on `ctx.page.account`; the account shell draws the greeting and the navigation around this.
 * With no account data — the only way that happens is a merchant putting this section somewhere the
 * allowlist does not — it renders nothing rather than an empty order table.
 */
function MainAccount({ ctx }: SectionProps) {
  const account = ctx.page.account;
  if (!account) return null;
  const { orders, page, pageCount, total } = account;
  const date = dateFormat(ctx.sf.store.ianaTimezone);
  const pageHref = (n: number) => `${ctx.sf.base}/account${n > 1 ? `?page=${n}` : ""}`;

  if (total === 0) {
    return (
      <div className={cn(cardClass, "px-6 py-14 text-center")}>
        <p className="font-medium">No orders yet</p>
        <p className="mt-1 text-sm opacity-70">When you place an order, it will show up here.</p>
        <Link href={`${ctx.sf.base}/collections/all`} className="sf-button mt-6">
          Start shopping
        </Link>
      </div>
    );
  }

  return (
    <>
      {/* phones: one card per order */}
      <ul className="space-y-3 sm:hidden" aria-label="Your orders">
        {orders.map((o) => (
          <li key={o.id} className={cn(cardClass, "p-4 text-sm")}>
            <div className="flex items-baseline justify-between gap-3">
              <Link href={`${ctx.sf.base}/orders/${o.statusPageToken}`} className="font-medium underline underline-offset-4">
                {o.name}
              </Link>
              <span className="tabular-nums">{formatMoney(o.totalPrice, o.currencyCode)}</span>
            </div>
            <p className="mt-1 text-xs opacity-60">
              <time dateTime={o.processedAt.toISOString()}>{date.format(o.processedAt)}</time> · {o.itemCount} {o.itemCount === 1 ? "item" : "items"}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <OrderStatuses order={o} />
            </div>
          </li>
        ))}
      </ul>
      {/* wider screens: a table */}
      <div className={cn(cardClass, "hidden overflow-x-auto sm:block")}>
        <table className="w-full min-w-[36rem] text-left text-sm">
          <caption className="sr-only">Your orders, newest first</caption>
          <thead className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] text-xs uppercase tracking-wide">
            <tr className="opacity-70">
              <th scope="col" className="px-4 py-3 font-medium">Order</th>
              <th scope="col" className="px-4 py-3 font-medium">Date</th>
              <th scope="col" className="px-4 py-3 font-medium">Payment</th>
              <th scope="col" className="px-4 py-3 font-medium">Fulfillment</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[color-mix(in_srgb,var(--sf-text)_10%,transparent)]">
            {orders.map((o) => (
              <tr key={o.id}>
                <th scope="row" className="px-4 py-4 font-medium">
                  <Link href={`${ctx.sf.base}/orders/${o.statusPageToken}`} className="underline underline-offset-4">
                    {o.name}
                  </Link>
                  <span className="block text-xs font-normal opacity-60">
                    {o.itemCount} {o.itemCount === 1 ? "item" : "items"}
                  </span>
                </th>
                <td className="px-4 py-4">
                  <time dateTime={o.processedAt.toISOString()}>{date.format(o.processedAt)}</time>
                </td>
                <OrderStatuses order={o} cell />

                <td className="px-4 py-4 text-right tabular-nums">{formatMoney(o.totalPrice, o.currencyCode)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pageCount > 1 && (
        <nav aria-label="Order pages" className="mt-6 flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="underline underline-offset-4">
              Newer orders
            </Link>
          ) : (
            <span />
          )}
          <span className="opacity-70">
            Page {page} of {pageCount}
          </span>
          {page < pageCount ? (
            <Link href={pageHref(page + 1)} className="underline underline-offset-4">
              Older orders
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </>
  );
}

export const miscSections: Record<string, SectionDefinition> = {
  "main-password": { schema: passwordSchema, Component: MainPassword },
  "main-search": { schema: searchSchema, Component: MainSearch },
  "main-cart": { schema: cartSchema, Component: MainCart },
  "main-page": { schema: pageSchema, Component: MainPage },
  "main-404": { schema: notFoundSchema, Component: Main404 },
  "main-account": { schema: accountSchema, Component: MainAccount },
};
