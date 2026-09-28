# Shopify Clone — multi-store platform for personal use

## Context

The working directory is empty (no code, no git). You asked for a "100%" Shopify clone for personal use, not to resell as a service. Two decisions were made with you:

1. **Shape: multi-store platform.** One login, create as many stores as you like; each store has its own admin data and its own storefront host, exactly like Shopify.
2. **Hosting: Vercel + Supabase.** App on Vercel, Postgres + file storage on Supabase provisioned through the Vercel Marketplace. Local development runs the Supabase CLI Docker stack, so nothing costs money until you deploy.

"100%" is read as *feature-complete for everything a merchant touches*: the admin (products, orders, customers, discounts, analytics, content, settings, staff), the online store (theme, pages, blog, navigation, domains, theme editor), checkout and payments, customer accounts, notifications. Deliberately excluded because they are businesses rather than software: Shopify Payments' banking and fraud infrastructure, POS hardware, the third-party app store, Shopify Capital/Balance. Features Shopify itself ships as apps (reviews, email campaigns) are last in the roadmap.

The project is decomposed into six phases. Each phase is a shippable increment with a "done when" check. Implementation starts with Phase 0 and proceeds in order; every phase gets tests before its code (calculators, services) and an end-to-end check.

## Defaults I chose (say so if you want different)

| Area | Choice | Why |
|---|---|---|
| App topology | One Next.js app serves the platform admin **and** every storefront, routed by hostname | One deploy, shared code, exactly how Shopify presents itself; can be split later |
| Auth | Better Auth (self-hosted in our Postgres), not Supabase Auth | Its organization plugin maps 1:1 onto "one account owns many stores with staff roles"; sessions stay independent of the storage provider |
| Card payments | Stripe **Payment Intents + Payment Element** | Stripe steers most integrations to Checkout Sessions, but a Shopify-style checkout computes discounts, shipping and tax itself and needs the custom flow. Manual methods (cash on delivery, bank deposit) work with no Stripe account at all |
| Admin look | Shopify Polaris design language rebuilt with shadcn/ui + Tailwind v4 | `@shopify/polaris` React is in maintenance and fights React 19/App Router; rebuilding the tokens gives the same look with no dead dependency |
| Storefront | Default theme modeled on Shopify's Dawn, rendered from JSON sections/blocks from day one | The Phase 4 theme editor then only edits JSON; nothing is rewritten |
| Money | Integer minor units (cents) + currency code, never floats | Matches Stripe, avoids rounding bugs; calculators are pure functions with unit tests |
| Rich text | Tiptap editor, stored as sanitized HTML | Same model as Shopify product descriptions |
| Search | Postgres full-text search | No extra service for personal scale |
| Background work | `after()` for post-response tasks + a `Job` table drained by a Vercel Cron route | Retries for emails and webhook deliveries with no queue product |

## Architecture

### Hosts and routing

| Surface | Production | Local |
|---|---|---|
| Platform: login, store picker, admin | `https://<root>/…`, admin at `/store/{handle}/…` | `http://localhost:3210/…` |
| Storefront | `https://{handle}.<root>` and custom domains | `http://{handle}.localhost:3210` (Chrome/Firefox resolve `*.localhost` to 127.0.0.1) |
| Path fallback (no wildcard domain yet) | `https://<root>/s/{handle}` | `http://localhost:3210/s/{handle}` |

- `src/proxy.ts` (Next 16 renamed middleware to `proxy`; Node runtime only) reads the Host header. Storefront hosts are rewritten to `/s/{handle}/{path}`; custom domains are resolved through a cached `Domain → store` lookup. `/api/*`, `/_next/*` and static files are never rewritten.
- Two root layouts through route groups: `src/app/(platform)/` and `src/app/(storefront)/s/[store]/`.
- Custom domains (Phase 4) are added to the Vercel project through the Vercel Domains API and verified from the admin.

### Auth and tenancy

- One Better Auth instance with the Prisma adapter and plugins: `organization` (store = organization, staff = members with role-based access control statements), `admin` (you, the platform owner), `emailOTP` (passwordless customer login on storefronts), `nextCookies`.
- `Store.id` **is** `organization.id` (1:1 sharing the primary key). The session's `activeOrganizationId` is the store being administered.
- Staff sessions live in a cookie on the root host; customer sessions live in a cookie on each storefront host. Cookies are host-scoped, so no cross-subdomain cookie configuration is needed and a customer of store A is not logged in on store B. `trustedOrigins` lists `http://*.localhost:3210` and `https://*.<root>`.
- Customers are a store-scoped `Customer` row with an optional link to the global `user` row. The same email can be a customer of several stores, each with its own record, as in Shopify.
- Every Server Action re-validates: parse input with Zod, `requireStore(handle, permission)` (session + membership + permission), then call the service. Next.js documents that Server Functions are reachable by direct POST, so this is not optional.
- Unverified detail to test first in Phase 0: session cookies on `{handle}.localhost` subdomains (Better Auth has no official recipe). Fallback is the path mode `/s/{handle}`.

### Data layer

- Prisma **7.10.0 pinned** (`prisma` 8 is only a release candidate as of 2026-09-12 and its CLI is a rewrite). `prisma-client` generator with `output = "../src/generated/prisma"`, `@prisma/adapter-pg`, config in `prisma.config.ts` (the `datasource` block carries no URL in v7).
- Runtime connects with the pooled URL (`POSTGRES_PRISMA_URL` from the Vercel Supabase integration → `DATABASE_URL`); migrations use the direct URL (`POSTGRES_URL_NON_POOLING` → `DIRECT_URL`) from `prisma.config.ts`. Locally both point at `postgresql://postgres:postgres@127.0.0.1:54322/postgres`.
- Domain services live in `src/server/modules/<domain>/` and every function takes `storeId` explicitly; Prisma queries always filter by it. Unique constraints are store-scoped (`@@unique([storeId, handle])`).
- IDs: `uuid(7)` (time-ordered). Human numbers (order #1001) are per-store sequences.

### Files, email, jobs, caching

- **Files:** Supabase Storage through its S3-compatible endpoint with `@aws-sdk/client-s3`. Uploads go through a route handler (`/api/upload?store={handle}` since Phase 7 — the handle moved to the query string so the route can authorize before it parses a body; **"Vercel accepts 100 MB bodies" is unverified**, never checked against the platform's current published limit, and Phase 7 deliberately flagged it rather than replace one unchecked number with another — see Appendix V) into a public `media` bucket under `stores/{storeId}/…`; the storefront uses `next/image` with `remotePatterns` for the Supabase host. Dev needs `images.dangerouslyAllowLocalIP` because Next 16 blocks optimizing images from 127.0.0.1. Local buckets are declared in `supabase/config.toml`.
- **Email:** one `sendEmail()` in `src/server/email/`; templates with React Email; Resend in production, Nodemailer → Mailpit (port 54325, inbox at http://127.0.0.1:54324) in development.
- **Jobs:** `after()` from `next/server` for fire-and-forget work; a `Job` table with attempts/backoff drained by `/api/cron/jobs` on a Vercel Cron schedule for retries, outgoing webhooks, abandoned-checkout emails, automated-collection recompute.
- **Caching:** `cacheComponents: true`. Storefront reads are `'use cache'` functions tagged per store (`store:{id}:products`, `product:{id}`); admin layouts wrap page content in `<Suspense>` with skeletons (Shopify admin does the same). Mutations call `updateTag()` in Server Actions and `revalidateTag(tag, 'max')` in route handlers (Next 16 requires the second argument). If this slows development it is a one-line switch to turn off.

## Stack (versions verified against live docs on 2026-09-12)

| Package | Version | Notes |
|---|---|---|
| next / react | 16.3.5 / 19.2 | Turbopack default, `proxy.ts`, Cache Components, async `params`/`cookies` |
| prisma, @prisma/client, @prisma/adapter-pg | 7.10.0 (pinned) | `postinstall: prisma generate` for Vercel |
| better-auth | 1.7.4 | CLI is `npx auth@latest generate` (the old `@better-auth/cli` is deprecated) |
| tailwindcss / shadcn CLI | 4.3.3 / 4.21.0 | `npx shadcn@latest init --yes --base radix --css-variables`; base color is fixed at init (neutral) |
| @tanstack/react-table | 9.x | shadcn's data-table pattern uses the **v9** API (`useTable`, `createColumnHelper`), not v8 |
| recharts (via shadcn chart) | 3.x | analytics charts |
| zod | 4.6 | `import * as z from "zod"` |
| stripe / @stripe/stripe-js / @stripe/react-stripe-js | 22.6 / 9.16 / 6.10 | API version `2026-08-26.dahlia`; Stripe CLI for local webhooks |
| @aws-sdk/client-s3 | latest | `forcePathStyle: true` against Supabase |
| resend / react-email / nodemailer | 6.28 / 6.9 / 10.0 | `render`/`pretty` import from `react-email` in v6 |
| supabase (CLI, devDependency) | 2.117 | `supabase start` → API 54321, Postgres 54322, Studio 54323, Mailpit 54324/54325 |
| @tiptap/react + starter-kit | latest | rich text |
| vitest, @playwright/test | latest | unit/integration and end-to-end |
| pnpm | 12.3 (installed) | package manager |

Local tooling already present: Node 24, Docker 29, psql 17, Vercel CLI 58 (upgrade to latest before linking), Supabase CLI 2.98.

## Project structure

```
shopify-clone/                      (package name; lives directly in this folder)
├─ prisma/schema.prisma, migrations/, seed.ts
├─ prisma.config.ts
├─ supabase/config.toml              (local stack; auth disabled, media bucket declared)
├─ src/
│  ├─ proxy.ts                       host → /s/{handle} rewrite, custom-domain lookup
│  ├─ app/
│  │  ├─ (platform)/                 root layout A (root host)
│  │  │  ├─ login, signup, verify, forgot-password
│  │  │  ├─ stores/                  store picker + "Create store" wizard
│  │  │  └─ store/[handle]/          admin shell: sidebar, topbar, <Suspense>
│  │  │     ├─ page.tsx (Home)  orders/  products/  customers/  content/
│  │  │     ├─ analytics/  marketing/  discounts/  online-store/  settings/
│  │  ├─ (storefront)/s/[store]/     root layout B (storefront hosts)
│  │  │  ├─ page.tsx  products/[handle]  collections/[handle]  search  cart
│  │  │  ├─ checkout/[token]  orders/[token]  account/…  pages/[handle]  blogs/…  policies/…
│  │  └─ api/  auth/[...all]  stripe/webhook  upload  cron/jobs  storefront/events
│  ├─ server/
│  │  ├─ db.ts  auth.ts  storage.ts  email/  jobs/  money.ts  permissions.ts
│  │  └─ modules/  stores  staff  products  collections  inventory  files  cart
│  │        checkout  shipping  tax  discounts  payments  orders  fulfillment  refunds
│  │        customers  giftcards  analytics  content  theme  domains  webhooks  notifications
│  ├─ components/  ui/ (shadcn)  admin/ (Polaris-style primitives)  storefront/ (theme sections)
│  ├─ emails/                        React Email templates
│  └─ lib/                           shared pure helpers (money formatting, slugs, zod schemas)
├─ tests/  unit/  integration/  e2e/
└─ vercel.json (crons), .env.example, README.md
```

## Data model (summary; full Prisma draft in Appendix A)

- **Platform:** Better Auth tables (`user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `organizationRole`) + `Store` (id = organization id; name, handle, currency, country, timezone, order number prefix/sequence, settings JSON) + `Domain` + `StoreEvent` (activity log) + `Job`.
- **Catalog:** `Product` (status active/draft/archived, handle, vendor, type, tags, descriptionHtml, SEO), `ProductOption` + values, `ProductVariant` (price, compareAtPrice, cost, sku, barcode, weight, taxable, requiresShipping, inventoryPolicy continue/deny, position), `ProductMedia`, `Collection` (manual or automated with rule set + disjunctive flag, sort order), `CollectionProduct`, `File`.
- **Inventory:** `Location`, `InventoryItem` (1:1 variant, tracked flag), `InventoryLevel` (item × location: available, committed, incoming), `InventoryAdjustment` log.
- **Selling:** `Cart`/`Checkout` (token, line items with snapshot of price, discount codes, shipping selection, addresses, Stripe payment intent id, recovery email state), `Order` (number, financialStatus, fulfillmentStatus, totals, tax lines, addresses, note, tags, cancel reason, closedAt), `OrderLineItem` (with discount allocations and tax lines), `OrderTransaction` (kind sale/authorization/capture/refund/void; gateway stripe/manual; stripe ids), `Fulfillment` + items + tracking, `Refund` + line items + restock flags, `DraftOrder`, `OrderEvent` (timeline).
- **Pricing rules:** `Discount` (classes product/order/shipping; method code/automatic; value; buy X get Y config; combinesWith flags; min requirements; customer eligibility; usage limits; dates), `DiscountCode`, `DiscountUsage`; `ShippingProfile` → `ShippingZone` (countries/provinces) → `ShippingRate` (flat, price- or weight-conditioned) + local pickup; `TaxRate` by country/region with per-store "prices include tax".
- **Customers:** `Customer` (store-scoped, optional userId, email, marketing consent, tax exempt, tags, note, stats), `CustomerAddress`, `CustomerSegment` (saved filters), `GiftCard` + transactions.
- **Content & theme:** `Theme` (settings JSON, templates JSON with sections/blocks, published flag), `Menu`/`MenuItem`, `Page`, `Blog`/`Article`, `UrlRedirect`, `Policy`, `NotificationTemplate`.
- **Extensibility:** `MetafieldDefinition`/`Metafield`, `Metaobject`, `WebhookSubscription`/`WebhookDelivery`, `AccessToken` (Admin/Storefront API), `StorefrontEvent`.

## Roadmap

### Phase 0 — Foundation (platform, auth, admin shell, deploy pipeline)
Scaffold, local Supabase stack, Prisma schema + migrations + seed, Better Auth with organizations, host routing, platform pages (sign up, log in, verify email, store picker, create-store wizard), Polaris-style admin shell with all navigation entries (empty states), storage + email adapters, test tooling, first Vercel deploy with the Supabase Marketplace integration.
**Done when:** you sign up, create two stores, switch between them in the admin, and `store-a.localhost:3210` / `store-b.localhost:3210` render a placeholder storefront with the store's name; `pnpm test`, `pnpm typecheck`, `pnpm build` pass; the same works on the Vercel URL in path mode.

### Phase 1 — Catalog and storefront
Admin: products (list with tabs/filters/bulk actions, editor with media, options → variants, pricing, inventory per location, shipping, SEO, contextual save bar), collections (manual + automated rules), inventory page, locations, files library, navigation menus, basic theme settings. Storefront (Dawn-style): header/footer, home sections, collection pages with filters and sorting, product page with variant picker, search, cart page + drawer (server cart via cookie), policy pages, sitemap/robots/metadata.
**Done when:** a product with 3 options and images created in the admin appears on the storefront, is filterable, and can be added to the cart; changing a tag moves it in/out of an automated collection; product pages are served from cache and invalidated on edit.

### Phase 2 — Checkout, shipping, taxes, discounts, payments, orders
Settings for shipping profiles/zones/rates, taxes, payment methods. One-page Shopify-style checkout (contact → delivery → shipping method → payment, order summary with discount code field). Discount engine and Discounts admin (amount off products/order, buy X get Y, free shipping; code or automatic; combinations; minimums; eligibility; usage limits; schedules). Stripe Payment Intents + Payment Element, webhook route with signature check and event dedupe, manual payment methods. Orders admin: list tabs, order page (items, payment, customer, addresses, timeline, tags, notes), mark as paid, fulfill with tracking, cancel with restock, refund with restock, archive, packing slip; draft orders with invoice email; abandoned checkouts with recovery email; order status page; order/shipping/refund emails.
**Done when:** Stripe test card 4242 completes a checkout, the webhook creates a paid order with inventory decremented and a confirmation email in Mailpit; a refund from the admin appears in the Stripe test dashboard; a cash-on-delivery order completes with no Stripe keys configured.

### Phase 3 — Customers, accounts, gift cards, analytics, settings
Customers admin (list, filters, saved segments, profile with orders/addresses/notes/tags/consent, CSV export). Storefront customer accounts with email OTP login (orders, addresses, profile). Gift cards (issue, balance, redeem at checkout). Analytics dashboard and reports (sales, orders, AOV, sessions, conversion, top products, date-range compare) fed by a storefront event beacon. Settings: general, staff and permissions (invites, roles, custom roles), locations, notifications editing, checkout settings, policies, activity log. Metafield definitions and values in editors.
**Done when:** a customer logs in with an OTP from Mailpit and sees their orders; a staff member invited with a "limited" role cannot open Settings; the dashboard's numbers match a SQL check against orders.

### Phase 4 — Online Store: theme editor, CMS, domains
Theme editor with live preview: add/remove/reorder sections and blocks per template, section settings from schemas, theme settings (colors, typography, layout), draft/publish, theme library. Pages, blogs/articles, nested navigation editor, URL redirects, password page, SEO defaults. Custom domains per store through the Vercel Domains API with verification status and primary-domain redirects.
**Done when:** rearranging the home page in the editor changes the live storefront after publish, and a custom domain you own serves a store.

### Phase 5 — Platform tail
Markets (multi-currency pricing per market, country routing), Admin API + Storefront API with per-store access tokens, outgoing webhooks (HMAC-signed, retried), order editing, returns, inventory transfers, product reviews, basic email campaigns, optional Stripe-based subscriptions. Each item is its own small spec when reached.
**Built:** the first five — webhooks (Appendix M), the Admin and Storefront APIs (N), markets (O), returns (P) and order editing (Q). Then, in a second pass, inventory transfers (Appendix R), product reviews (S) and basic email campaigns (T). **Not built:** Stripe-based subscriptions — deferred until real Stripe test keys exist, because without them the area reduces to an unpaid-order scheduler and a test suite that asserts our own assumptions about Stripe back to us; the design is kept with the other Phase 5 specs and nothing later depends on it. It stays on this list rather than moving to Appendix I, because it is still wanted. Two smaller promises in the same shape went the other way in Phase 7 (Appendix V): Settings' **Plan** and **Billing** rows, and the four catch-all routes behind them, are deleted. This platform bills nobody — there is no subscription to sell a merchant and no invoice to show them — so those rows were promises to charge somebody on a system with no billing, and an unrouted admin URL now gets the real 404 instead of "Plan is coming in Phase 5".
**Done when:** a merchant can register a webhook endpoint and watch signed deliveries arrive and retry, read and write the store over both HTTP APIs with a scoped token, sell the same catalogue at a market's own prices, take items back through a return that restocks and refunds, and add or remove items on a placed order with the money on both sides landing to the cent.

### Phase 6 — Hardening tail
Not new surface area: the gaps between what the app claims and what it does, found by building it for production and reading the whole tree against that build. Four kinds of work — the deployment itself (env validation that fails loudly, security headers, an error boundary, a health route, robots and sitemap), data lifetime (retention sweeps, cart cleanup, a real deletion path for a person's data), money and delivery correctness (gift cards held rather than charged last, chargebacks recorded, multi-location stock, campaigns that cannot mail a list twice, bounced addresses suppressed), and the features an admin screen already advertises but never sends (shipping notifications, fulfillment holds, best-selling sort, rest-of-world free shipping). Every item is provable against the local database or a unit test; each is small enough to build and verify on its own, and 24 of them run in five parallel groups after one schema pass.
**Built:** all 24, in five groups — the front door (env boot check, security headers, robots and sitemap, best-selling sort, accounts-required enforced server-side), data lifetime (error boundaries and a global 404, retention sweeps and cart cleanup, gift card holds, one consent write path, metafields deleted with their owner), money and people (disputes recorded and Stripe events reprocessed, customer redaction, stock split across locations, campaign resume, a verify-email page), what the admin already advertised (six notifications that never sent, `/api/health` and a Jobs screen, rest-of-world free shipping, app attribution in the activity log, order-edit resume), and the tail (fulfillment holds, bounce suppression through a signed Resend webhook, a media-URL repair script, and these documents). Appendix U records each one, its decisions and its limits. **Deferred:** a counter-reconciliation job, fulfillment scheduling and re-routing, signed direct-to-bucket uploads, three-valued `accountsEnabled` at checkout, dropping the two reserved `JobType` values, and the webhook DNS-rebinding window — each with its reason in Appendix U's closing list, and none of them blocking anything.
**Done when:** `pnpm build` completes with no error on a tree where a missing `ROOT_DOMAIN` under `NODE_ENV=production` refuses to boot rather than serving a dead site; the wave's tests pass — `pnpm typecheck`, `pnpm test` (the suite's one `it.fails` in `tests/unit/commerce/pricing.test.ts` now passing, plus the new retention, consent, notifications, sitemap, gift-card-hold, dispute and email-webhook cases) and the Playwright specs each item touched; and a store left running for a simulated year does not grow its analytics, job and delivery tables without bound.

### Phase 7 — Backlog
Not a new area either: the forty things earlier waves wrote down as known gaps, follow-ups and deferrals, re-read against the code as it actually stands rather than against the note that recorded them. Each was verified by an area skeptic before anything was built — eighteen still stood, twenty were real but not worth a slot and were postponed with a scoped v1 each, and two turned out to be settled or mis-stated and were refuted. Wave A builds the eighteen minus one, in a groundwork commit and twelve work items over three parallel groups, with the documents closing. Wave B then re-planned the twenty postponed ones against the same tree and built fifteen of them, in the same shape — one groundwork commit, twelve work items over three parallel groups, and the documents — leaving five that still wait.
**Built:** every single-address email lookup compared with `=` on `lower("email")` instead of Prisma's `mode: "insensitive"` (one of the five was an authorization decision); `marketing` as a permission of its own, with a data migration that grants it to every custom role already holding `customers:write`; part payments on "Mark as paid"; `/api/upload` authorizing and refusing an oversized `Content-Length` before it parses a body; redaction reaching `DiscountUsage` and the recipient and subject of notification deliveries; a gift card a buyer can address to somebody else; a refund that restocks shipped units where each parcel shipped from; `Dispute.stripeCreatedAt` so the card says "Opened"; duplicating a campaign into a new draft; the storefront login saying why it is asking and a warning before deactivating a location with stock in transit; Settings without its Plan, Billing and Languages rows or the catch-all routes behind them; and the coverage four items had only argued for (order-edit analytics per bucket, the review action's five gates in order, an e2e mail sweep and no skipped Playwright case).
**Also built, in wave B:** fifteen of the twenty items wave A postponed, through twelve work items — two fulfillment webhook topics emitted and a five-second cache window so a brand-new endpoint starts receiving in seconds; a manual collection that reads back and writes back in full through the Admin API, and an editor that no longer drops the products it never showed; an admin that stops offering a comment setting that means nothing and starts warning when a market names a country no shipping zone covers; one staff new-review email an hour, carrying how many are waiting; a cart that follows the shopper to a second browser; a campaign block priced for the market the recipient's saved address is in; custom data on the shop, a location and a draft order; the signed-in account page as a theme template; a customer who can rewrite or withdraw their own review, and one store-wide cache tag fewer; stock a draft order can hold until a date; a shipment that can be moved to another location with its units; and one postage charge an order edit can add. Appendix W records each one, its decisions and its limits.
**Still postponed:** five of those twenty — webhook DNS rebinding (by design, with its trigger named), order-edit auto-charge (blocked on real Stripe keys), sitemap pagination (a design cost, not a scale one), metaobject menu links (blocked on a storefront route that does not exist) and Appendix I's unverified Shopify spellings (blocked on the open web, and unprovable by any test here). `reconcile-counters` was the one standing item wave A dropped, for a reason worth keeping: with no drift path in the tree, a recompute pass that gets one statement wrong overwrites correct data. Appendix V's Wave B section carries all twenty — the fifteen struck with what each v1 cut, the five whole with the reason each waits — so the next wave starts from the repo.
**Done when:** `grep -rn 'email: { equals' src/ --exclude-dir=generated` returns nothing; a member with `customers:read` sees no Marketing entry and `customers:write` alone cannot send a campaign, while the groundwork migration run against real rows proves nobody who could send yesterday lost it; a part payment lands the order on `PARTIALLY_PAID` without releasing its payment hold and the payment that clears the balance releases it; a refund of a line that shipped from two locations writes one inventory movement per location; every href in the admin nav resolves to a page; a 260-product manual collection survives both an Admin API round trip and a save from the admin editor; signing in on a second browser finds the cart left on the first; a draft order holds its stock until a date and completing it moves those units onto the order; adding postage to a placed order leaves `totalPrice = subtotalPrice + totalShippingPrice + (taxesIncluded ? 0 : totalTax)` true; and `pnpm typecheck`, `pnpm test` and the full Playwright suite are green.

**After Phase 7 — Sign in with Google:** Continue with Google on the platform's login for merchants and staff, switched on by two environment variables and held to the same invite-only rule as a password sign-up, while storefront customers keep their email codes; Appendix X records it.

## Phase 0 in detail

Commands run from this folder (the folder name has spaces, so the app is scaffolded under a valid package name and moved to the root):

```bash
pnpm create next-app@latest shopify-clone --typescript --tailwind --eslint --app --src-dir --import-alias "@/*" --use-pnpm --yes
mv shopify-clone/{*,.*} . 2>/dev/null; rmdir shopify-clone
pnpm add -D prisma@7.10.0 @types/pg tsx supabase vitest @vitejs/plugin-react @playwright/test @types/nodemailer
pnpm add @prisma/client@7.10.0 @prisma/adapter-pg pg better-auth zod @aws-sdk/client-s3 resend react-email nodemailer stripe @stripe/stripe-js @stripe/react-stripe-js @tanstack/react-table @tiptap/react @tiptap/starter-kit
npx prisma init --datasource-provider postgresql --output ../src/generated/prisma
npx supabase init && npx supabase start
npx shadcn@latest init --yes --base radix --css-variables
npx shadcn@latest add --yes sidebar sheet command calendar chart sonner table form dialog dropdown-menu select input label badge card tabs skeleton breadcrumb avatar separator scroll-area popover tooltip alert-dialog checkbox switch textarea pagination button-group input-group field empty item kbd spinner combobox drawer input-otp
```

Files to create, in order:

1. `next.config.ts`: `cacheComponents: true`, `images.remotePatterns` (Supabase host + local API), `dangerouslyAllowLocalIP` in dev only.
2. `supabase/config.toml`: `[auth] enabled = false`; `[storage.buckets.media]` with `public = true`, `file_size_limit = "25MiB"`, image/video MIME types (applied locally on `supabase start`; the CLI can push the same config to the hosted project). `.env.local` from `supabase status -o json` (`DB_URL`, `API_URL`, `S3_PROTOCOL_ACCESS_KEY_ID`, `S3_PROTOCOL_ACCESS_KEY_SECRET`, `S3_PROTOCOL_REGION=local`, S3 endpoint `http://127.0.0.1:54321/storage/v1/s3`) + `BETTER_AUTH_SECRET` (`npx auth@latest secret`), `BETTER_AUTH_URL`, `ROOT_DOMAIN=localhost:3210`, SMTP host/port for Mailpit.
3. `prisma/schema.prisma` with the Phase 0 slice of Appendix A (Store, Domain, Location, File, Event, Job); each later phase adds its own domain's models from the appendix in a new migration, so the design is fixed up front but materialized incrementally. `prisma.config.ts` (schema path, `migrations.seed = "tsx prisma/seed.ts"`, `datasource.url = env("DIRECT_URL")`), `src/server/db.ts` singleton with `PrismaPg`. Run `npx auth@latest generate` to emit the Better Auth models, then `prisma migrate dev --name init`. Partial unique indexes and CHECK constraints (one default location, one primary domain, one published theme, …) are hand-written SQL inside the migration files.
4. `src/server/auth.ts` (plugins above; `emailAndPassword` with verification email; `organization` with access-control statements for `products, orders, customers, discounts, content, analytics, settings, staff` and roles owner/admin/staff/limited; `allowUserToCreateOrganization` gated by `PLATFORM_SIGNUP_MODE`), `src/app/api/auth/[...all]/route.ts`, `src/lib/auth-client.ts`, `src/server/permissions.ts` with `requireUser()` / `requireStore(handle, permission)`.
5. `src/proxy.ts` host routing + `src/server/modules/stores` (create store: organization + `Store` + default location, menus, policies, theme, notification templates, shipping profile) + `getStoreByHandle` (`'use cache'`, tagged).
6. `(platform)` pages: login, signup, verify, store picker, create-store wizard, admin shell (`components/admin/`: `Page`, `Card`, `IndexTable`, `SaveBar`, `Badge`, `EmptyState`, sidebar with Shopify's nav order: Home, Orders, Products, Customers, Content, Analytics, Marketing, Discounts, Online Store, Settings).
7. `(storefront)/s/[store]/layout.tsx` + placeholder home; `src/server/storage.ts` (S3 client, `putObject`, public URL) + `/api/upload`; `src/server/email/` (`sendEmail`, Resend/Nodemailer switch) + verification email template.
8. `prisma/seed.ts`: your user, a demo store with sample products for later phases.
9. Tooling: `vitest.config.ts`, `playwright.config.ts`, scripts `dev`, `build`, `typecheck`, `test`, `test:e2e`, `db:migrate`, `db:seed`, `db:reset`; `.env.example`; README with the local runbook.
10. Git init + commit. Deploy: `pnpm add -g vercel@latest`, `vercel link`, `vercel integration add supabase` (you may need to finish a browser step), map `POSTGRES_PRISMA_URL`→`DATABASE_URL` and `POSTGRES_URL_NON_POOLING`→`DIRECT_URL` in Vercel env, create the `media` bucket in the Supabase dashboard, `vercel deploy`, run `prisma migrate deploy` against production. Marketplace discovery (run today, read-only) confirms `stripe` and `resend/resend-email` are installable the same way; they are added in Phase 2 (`vercel integration add stripe`, which links your Stripe account in the browser) and when production email is wanted (`vercel integration add resend/resend-email`), so keys are synced into Vercel env rather than pasted by hand.

## Cross-cutting conventions

- **Store scoping is enforced at the service boundary.** No Prisma call outside `src/server/modules`; every module function's first argument is `storeId`. A unit test scans the schema and fails if a commerce model lacks `storeId`.
- **Server Actions:** Zod-parse → `requireStore` → service → `updateTag` → return `{ ok: true, data } | { ok: false, error }`; never throw for expected failures. Forms use react-hook-form + shadcn `Form` with the same Zod schema, and the Polaris contextual save bar.
- **Calculators are pure and test-driven:** money, discounts, shipping, tax, inventory transitions live in `src/lib/*` or module `engine.ts` files with Vitest specs written first.
- **Route handlers** (webhooks, uploads, cron) verify a secret or signature, return 2xx fast, and push heavy work to `after()` or `Job`.
- **UI language:** admin follows Polaris (Inter, 13px body, neutral canvas, white cards, dark primary button, green/amber/red status badges, page header with primary action, index tables with tabs/filters/bulk actions, skeleton pages). Storefront follows Dawn (large type, generous whitespace, section-based pages).
- **Commits per task**, conventional messages; `pnpm typecheck && pnpm test` before each commit.

## Verification

- **Local runbook:** `npx supabase start` → `pnpm db:migrate && pnpm db:seed` → `pnpm dev` → admin at http://localhost:3210, storefront at http://demo.localhost:3210, Mailpit at http://127.0.0.1:54324, Studio at http://127.0.0.1:54323. For Phase 2: `stripe listen --forward-to localhost:3210/api/stripe/webhook`. The dev server uses port 3210 (set in the `dev` script and `ROOT_DOMAIN`) so it never collides with other local apps on 3000; the local database runs on 5433 (`pnpm db:local:start`) when Docker is unavailable.
- **Automated:** Vitest unit specs for every calculator; integration specs for services against the local database (reset between runs); Playwright flows: sign up → create store → create product → storefront add to cart → checkout with test card → order appears in admin → refund. `pnpm build` must pass with Cache Components enabled.
- **Manual per phase:** the "done when" checks above, executed in the in-app browser, plus the Vercel deployment in path mode after each phase.

## What I will need from you during implementation

- Nothing to start; Phases 0–1 run fully locally.
- Phase 0 deploy: the Vercel CLI is already logged in (account `imaarturkey-netizen`) and has the marketplace commands; a browser step may still be needed for the Supabase Marketplace integration if the CLI asks for it.
- Phase 2: Stripe **test** keys (`sk_test…`, `pk_test…`) and the Stripe CLI (not installed yet: `brew install stripe/stripe-cli/stripe`, then `stripe login`); without them, manual payment methods still work.
- Phase 4: a domain you own, with nameservers or a wildcard CNAME pointed at Vercel, for `{handle}.<root>` storefronts and custom domains. Until then, storefronts use the path mode on the Vercel URL.
- Production email: a Resend API key and verified sender domain (Mailpit covers development).

## Appendices — design reference (verified against shopify.dev Admin API object pages on 2026-09-13 unless noted in Appendix I)

Money is integer minor units in `Order.currencyCode`. Rates are stored as parts-per-million (`ratePpm`) and percentages as basis points (`percentageBps`). Every mutation below runs inside one Postgres transaction and writes its ledger/event rows in the same transaction.

## Appendix A — Prisma schema draft

Conventions: `String @id @default(uuid(7))`, `createdAt`/`updatedAt` on every table, `storeId` + `onDelete: Cascade` on every store-scoped table, money as `Int` minor units. `Store` carries a back-relation array for every store-scoped model (omitted below for brevity; Prisma requires them). Comments starting with `-- migration SQL` are partial unique indexes added by hand to the migration.

### A.1 Header and Better Auth reference

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}
datasource db {
  provider = "postgresql"   // no url in Prisma 7: prisma.config.ts → datasource.url = env("DIRECT_URL")
}
// Better Auth 1.7.4 models (organization + admin + emailOTP plugins) are generated by `npx auth@latest generate`:
//   user, session (activeOrganizationId), account, verification, organization (id, name, slug, logo, metadata),
//   member (organizationId, userId, role), invitation, organizationRole
// Add back-relations: Organization.store Store?, User.customers Customer[], Member.staffProfile StaffMemberProfile?
```

### A.2 Tenancy, store settings, staff profile, payment providers

```prisma
enum UnitSystem { METRIC_SYSTEM IMPERIAL_SYSTEM }
enum WeightUnit { GRAMS KILOGRAMS OUNCES POUNDS }
enum CustomerAccountsSetting { DISABLED OPTIONAL REQUIRED }
enum PaymentProviderKind { STRIPE MANUAL }
enum CaptureMethod { AUTOMATIC MANUAL }

model Store {
  id                            String   @id                       // == organization.id (1:1, shared PK)
  organization                  Organization @relation(fields: [id], references: [id], onDelete: Cascade)
  name                          String
  email                         String                             // owner / sender
  contactEmail                  String?
  description                   String?
  shopOwnerName                 String?
  currencyCode                  String   @db.Char(3)               // store currency for all Int money
  moneyFormat                   String   @default("${{amount}}")
  moneyWithCurrencyFormat       String   @default("${{amount}} {{currency}}")
  ianaTimezone                  String   @default("UTC")
  primaryLocale                 String   @default("en")
  unitSystem                    UnitSystem @default(METRIC_SYSTEM)
  weightUnit                    WeightUnit @default(KILOGRAMS)
  taxesIncluded                 Boolean  @default(false)
  taxShipping                   Boolean  @default(false)
  customerAccounts              CustomerAccountsSetting @default(OPTIONAL)
  orderNumberFormatPrefix       String   @default("#")
  orderNumberFormatSuffix       String   @default("")
  nextOrderNumber               Int      @default(1001)            // bumped under row lock
  nextDraftOrderNumber          Int      @default(1)
  address1 address2 city provinceCode zip phone   String?          // (one line each) ShopAddress
  countryCode                   String?  @db.Char(2)
  passwordEnabled               Boolean  @default(false)
  storefrontPassword            String?
  storefrontPasswordMessage     String?
  abandonedCheckoutEmailEnabled Boolean  @default(true)
  abandonedCheckoutDelayMinutes Int      @default(600)
  checkoutSettings              Json     @default("{}")            // requirePhone, showCompany, showAddress2, marketingConsentPrechecked, holdUnpaidFulfillment, staffNotificationEmails
  giftCardsEnabled              Boolean  @default(true)
  setupRequired                 Boolean  @default(true)
  createdAt                     DateTime @default(now())
  updatedAt                     DateTime @updatedAt
  // + back-relations to every store-scoped model
}

model StaffMemberProfile {          // staff extras not held by Better Auth
  id          String   @id @default(uuid(7))
  storeId     String;  store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  memberId    String   @unique;  member Member @relation(fields: [memberId], references: [id], onDelete: Cascade)
  firstName   String?
  lastName    String?
  phone       String?
  locale      String   @default("en")
  active      Boolean  @default(true)
  isShopOwner Boolean  @default(false)
  lastSeenAt  DateTime?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@index([storeId])
}

model PaymentProvider {             // Stripe + manual methods (bank deposit, cash on delivery)
  id                String   @id @default(uuid(7))
  storeId           String;  store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  kind              PaymentProviderKind
  handle            String                        // "stripe" | "bank_deposit" | "cash_on_delivery"
  name              String
  enabled           Boolean  @default(true)
  position          Int      @default(0)
  instructions      String?                       // manual: shown at checkout
  additionalDetails String?                       // manual: thank-you page / email
  captureMethod     CaptureMethod @default(AUTOMATIC)
  stripeAccountId   String?                       // null → platform Stripe account
  stripeLivemode    Boolean  @default(false)
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
  carts             Cart[]
  @@unique([storeId, handle])
  @@index([storeId, enabled, position])
  // -- migration SQL: CREATE UNIQUE INDEX payment_provider_one_stripe ON "PaymentProvider"("storeId") WHERE kind = 'STRIPE';
}
```

### A.3 Catalog

```prisma
enum ProductStatus { ACTIVE ARCHIVED DRAFT }
enum ProductVariantInventoryPolicy { DENY CONTINUE }
enum MediaContentType { EXTERNAL_VIDEO IMAGE MODEL_3D VIDEO }
enum MediaStatus { UPLOADED PROCESSING READY FAILED }
enum CollectionType { CUSTOM SMART }
enum CollectionSortOrder { ALPHA_ASC ALPHA_DESC BEST_SELLING CREATED CREATED_DESC MANUAL PRICE_ASC PRICE_DESC }
enum CollectionRuleColumn { IS_PRICE_REDUCED PRODUCT_CATEGORY_ID PRODUCT_METAFIELD_DEFINITION TAG TITLE TYPE VARIANT_COMPARE_AT_PRICE VARIANT_INVENTORY VARIANT_METAFIELD_DEFINITION VARIANT_PRICE VARIANT_TITLE VARIANT_WEIGHT VENDOR }
enum CollectionRuleRelation { CONTAINS ENDS_WITH EQUALS GREATER_THAN IS_NOT_SET IS_SET LESS_THAN NOT_CONTAINS NOT_EQUALS STARTS_WITH }

model Product {
  id                     String   @id @default(uuid(7))
  storeId                String;  store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  title                  String
  handle                 String
  descriptionHtml        String   @default("")
  vendor                 String   @default("")
  productType            String   @default("")
  category               String?
  tags                   String[] @default([])
  status                 ProductStatus @default(ACTIVE)   // ARCHIVED = soft delete
  publishedAt            DateTime?
  templateSuffix         String?
  seoTitle               String?
  seoDescription         String?
  isGiftCard             Boolean  @default(false)
  featuredMediaId        String?  @unique
  featuredMedia          ProductMedia? @relation("ProductFeaturedMedia", fields: [featuredMediaId], references: [id], onDelete: SetNull)
  createdAt              DateTime @default(now())
  updatedAt              DateTime @updatedAt
  options ProductOption[]; variants ProductVariant[]; media ProductMedia[] @relation("ProductMediaItems"); collections CollectionProduct[]
  lineItems LineItem[]; draftOrderLineItems DraftOrderLineItem[]; discountItems DiscountItem[]
  @@unique([storeId, handle])
  @@index([storeId, status, updatedAt(sort: Desc)])
  @@index([storeId, vendor]); @@index([storeId, productType]); @@index([storeId, publishedAt])
  @@index([tags], type: Gin)
}

model ProductOption {                 // ≤ 3 per product
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  productId String; product Product @relation(fields: [productId], references: [id], onDelete: Cascade)
  name      String                    // "Size"
  position  Int                       // 1..3
  linkedMetafieldNamespace String?; linkedMetafieldKey String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  optionValues ProductOptionValue[]; variantOptionValues ProductVariantOptionValue[]
  @@unique([productId, name]); @@unique([productId, position]); @@index([storeId])
}

model ProductOptionValue {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  optionId String; option ProductOption @relation(fields: [optionId], references: [id], onDelete: Cascade)
  name     String                     // "Large"
  position Int
  swatchColor String?; swatchMediaFileId String?; swatchMediaFile MediaFile? @relation(fields: [swatchMediaFileId], references: [id], onDelete: SetNull)
  linkedMetafieldValue String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  variantOptionValues ProductVariantOptionValue[]
  @@unique([optionId, name]); @@index([optionId, position]); @@index([storeId])
}

model ProductVariant {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  productId String; product Product @relation(fields: [productId], references: [id], onDelete: Cascade)
  title             String   @default("Default Title")   // option values joined by " / "
  position          Int
  price             Int
  compareAtPrice    Int?
  sku               String?
  barcode           String?
  taxable           Boolean  @default(true)
  inventoryPolicy   ProductVariantInventoryPolicy @default(DENY)
  inventoryItemId   String   @unique;  inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id])
  mediaId           String?;           media ProductMedia? @relation(fields: [mediaId], references: [id], onDelete: SetNull)
  deliveryProfileId String?;           deliveryProfile DeliveryProfile? @relation(fields: [deliveryProfileId], references: [id], onDelete: SetNull)
  optionValuesKey   String   @default("")                 // sorted option value ids joined "|" → unique combination
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  optionValues ProductVariantOptionValue[]; cartLines CartLine[]; lineItems LineItem[]; draftOrderLineItems DraftOrderLineItem[]; discountItems DiscountItem[]
  @@unique([productId, optionValuesKey]); @@unique([productId, position])
  @@index([storeId, sku]); @@index([storeId, barcode])
}

model ProductVariantOptionValue {     // selectedOptions, ≤ 3 rows per variant
  storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  variantId String; variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Cascade)
  optionId String; option ProductOption @relation(fields: [optionId], references: [id], onDelete: Cascade)
  optionValueId String; optionValue ProductOptionValue @relation(fields: [optionValueId], references: [id], onDelete: Cascade)
  @@id([variantId, optionId]); @@unique([variantId, optionValueId]); @@index([optionValueId]); @@index([storeId])
}

model MediaFile {                     // Files + MediaImage/Video: one uploaded asset
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  mediaContentType MediaContentType @default(IMAGE)
  status           MediaStatus @default(UPLOADED)
  filename         String
  storageKey       String              // bucket object path
  url              String              // public CDN url
  mimeType String?; byteSize Int?; width Int?; height Int?
  alt              String?
  thumbhash        String?
  externalVideoUrl String?
  fileErrors       Json     @default("[]")
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  productMedia ProductMedia[]; optionValueSwatches ProductOptionValue[]; collections Collection[]; articles Article[]
  @@index([storeId, createdAt(sort: Desc)]); @@index([storeId, mediaContentType])
}

model ProductMedia {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  productId String; product Product @relation("ProductMediaItems", fields: [productId], references: [id], onDelete: Cascade)
  mediaFileId String; mediaFile MediaFile @relation(fields: [mediaFileId], references: [id], onDelete: Cascade)
  position  Int
  alt       String?
  createdAt DateTime @default(now())
  featuredOf Product? @relation("ProductFeaturedMedia"); variants ProductVariant[]
  @@unique([productId, mediaFileId]); @@index([productId, position]); @@index([storeId])
}

model Collection {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type                        CollectionType @default(CUSTOM)   // SMART = has rules
  title                       String
  handle                      String
  descriptionHtml             String   @default("")
  imageFileId String?; image MediaFile? @relation(fields: [imageFileId], references: [id], onDelete: SetNull)
  sortOrder                   CollectionSortOrder @default(BEST_SELLING)
  templateSuffix              String?
  publishedAt                 DateTime?
  seoTitle String?; seoDescription String?
  ruleSetAppliedDisjunctively Boolean  @default(false)        // OR vs AND
  productsCount               Int      @default(0)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  rules CollectionRule[]; products CollectionProduct[]; discountItems DiscountItem[]; taxOverrides TaxOverride[]
  @@unique([storeId, handle]); @@index([storeId, type]); @@index([storeId, publishedAt])
}

model CollectionRule {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  collectionId String; collection Collection @relation(fields: [collectionId], references: [id], onDelete: Cascade)
  column            CollectionRuleColumn
  relation          CollectionRuleRelation
  condition         String              // "red", "1000" (minor units), "true"
  conditionObjectId String?
  position          Int      @default(0)
  @@index([collectionId]); @@index([storeId])
}

model CollectionProduct {             // membership for manual and smart collections (smart materialized by COLLECTION_RECOMPUTE job)
  storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  collectionId String; collection Collection @relation(fields: [collectionId], references: [id], onDelete: Cascade)
  productId String; product Product @relation(fields: [productId], references: [id], onDelete: Cascade)
  position  Int?
  createdAt DateTime @default(now())
  @@id([collectionId, productId]); @@index([productId]); @@index([collectionId, position]); @@index([storeId])
}
```

### A.4 Inventory and locations

```prisma
enum DeliveryLocalPickupTime { ONE_HOUR TWO_HOURS FOUR_HOURS TWENTY_FOUR_HOURS TWO_TO_FOUR_DAYS FIVE_OR_MORE_DAYS }
enum InventoryQuantityName { AVAILABLE COMMITTED INCOMING ON_HAND RESERVED DAMAGED QUALITY_CONTROL SAFETY_STOCK }
enum InventoryAdjustmentReason {
  CORRECTION CYCLE_COUNT_AVAILABLE DAMAGED MOVEMENT_CREATED MOVEMENT_UPDATED MOVEMENT_RECEIVED MOVEMENT_CANCELED OTHER PROMOTION QUALITY_CONTROL RECEIVED RESERVATION_CREATED RESERVATION_DELETED RESERVATION_UPDATED RESTOCK SAFETY_STOCK SHRINKAGE
  ORDER_PLACED ORDER_FULFILLED FULFILLMENT_CANCELLED ORDER_CANCELLED ORDER_LINE_REMOVED REFUND_RESTOCK   // ours
}

model Location {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  name                    String
  address1 address2 city provinceCode zip phone String?; countryCode String @db.Char(2); latitude Int?; longitude Int?   // micro-degrees
  isActive                Boolean  @default(true)
  deactivatedAt           DateTime?
  fulfillsOnlineOrders    Boolean  @default(true)
  fulfillmentPriority     Int      @default(0)           // lower = routed first
  isDefault               Boolean  @default(false)
  localPickupEnabled      Boolean  @default(false)
  localPickupInstructions String?
  localPickupTime         DeliveryLocalPickupTime @default(TWENTY_FOUR_HOURS)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  inventoryLevels InventoryLevel[]; inventoryAdjustments InventoryAdjustment[]; inventoryReservations InventoryReservation[]
  fulfillmentOrders FulfillmentOrder[]; fulfillments Fulfillment[]; refundLineItems RefundLineItem[]
  locationGroupLocations DeliveryLocationGroupLocation[]; shippingLinesPickup ShippingLine[]; cartsPickup Cart[]
  @@unique([storeId, name]); @@index([storeId, isActive, fulfillmentPriority])
  // -- migration SQL: CREATE UNIQUE INDEX location_one_default ON "Location"("storeId") WHERE "isDefault";
}

model InventoryItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  tracked              Boolean  @default(true)
  requiresShipping     Boolean  @default(true)
  weightGrams          Int      @default(0)
  weightUnit           WeightUnit @default(KILOGRAMS)   // merchant's display unit
  unitCost             Int?
  unitCostCurrencyCode String?  @db.Char(3)
  countryCodeOfOrigin  String?  @db.Char(2)
  provinceCodeOfOrigin String?
  harmonizedSystemCode String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  variant ProductVariant?; inventoryLevels InventoryLevel[]; adjustments InventoryAdjustment[]; reservations InventoryReservation[]; fulfillmentOrderLineItems FulfillmentOrderLineItem[]
  @@index([storeId])
}

model InventoryLevel {                // onHand = available + committed + reserved + damaged + safetyStock + qualityControl
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  inventoryItemId String; inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id], onDelete: Cascade)
  locationId String; location Location @relation(fields: [locationId], references: [id], onDelete: Cascade)
  available Int @default(0); committed Int @default(0); reserved Int @default(0); incoming Int @default(0)
  damaged Int @default(0); safetyStock Int @default(0); qualityControl Int @default(0)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([inventoryItemId, locationId]); @@index([storeId, locationId]); @@index([storeId, available])
}

model InventoryAdjustment {          // append-only ledger
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  groupId              String                       // one uuid per batch
  inventoryItemId String; inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id], onDelete: Cascade)
  locationId String; location Location @relation(fields: [locationId], references: [id], onDelete: Cascade)
  name                 InventoryQuantityName
  delta                Int
  quantityAfterChange  Int
  reason               InventoryAdjustmentReason
  referenceDocumentUri String?                      // "order:<id>", "refund:<id>", "fulfillment:<id>", "cart:<id>", "draft_order:<id>"
  userId               String?                      // staff actor; null = system
  createdAt            DateTime @default(now())
  @@index([storeId, inventoryItemId, createdAt(sort: Desc)]); @@index([storeId, groupId]); @@index([storeId, referenceDocumentUri])
}

model InventoryReservation {         // Stripe checkout (PI created → webhook) and DraftOrder.reserveInventoryUntil
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  inventoryItemId String; inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id], onDelete: Cascade)
  locationId String; location Location @relation(fields: [locationId], references: [id], onDelete: Cascade)
  quantity     Int
  cartId String?; cart Cart? @relation(fields: [cartId], references: [id], onDelete: Cascade)
  draftOrderId String?; draftOrder DraftOrder? @relation(fields: [draftOrderId], references: [id], onDelete: Cascade)
  expiresAt    DateTime
  consumedAt   DateTime?                            // reserved → committed
  releasedAt   DateTime?                            // expired/cancelled → available
  createdAt    DateTime @default(now())
  @@index([storeId, expiresAt]); @@index([cartId]); @@index([inventoryItemId, locationId])
}
```

### A.5 Customers and addresses

```prisma
enum CustomerState { ENABLED INVITED DISABLED DECLINED }
enum CustomerEmailMarketingState { NOT_SUBSCRIBED PENDING SUBSCRIBED UNSUBSCRIBED REDACTED INVALID }
enum CustomerSmsMarketingState { NOT_SUBSCRIBED PENDING SUBSCRIBED UNSUBSCRIBED }
enum CustomerMarketingOptInLevel { SINGLE_OPT_IN CONFIRMED_OPT_IN UNKNOWN }

model Customer {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  userId String?; user User? @relation(fields: [userId], references: [id], onDelete: SetNull)   // linked on first OTP login for this store
  email                    String?
  phone                    String?                        // E.164
  firstName String?; lastName String?
  state                    CustomerState @default(ENABLED)
  verifiedEmail            Boolean  @default(false)
  locale                   String?
  note                     String?
  tags                     String[] @default([])
  taxExempt                Boolean  @default(false)
  emailMarketingState      CustomerEmailMarketingState @default(NOT_SUBSCRIBED)
  emailMarketingOptInLevel CustomerMarketingOptInLevel @default(UNKNOWN)
  emailMarketingUpdatedAt  DateTime?
  smsMarketingState        CustomerSmsMarketingState @default(NOT_SUBSCRIBED)
  smsMarketingOptInLevel   CustomerMarketingOptInLevel @default(UNKNOWN)
  smsMarketingUpdatedAt    DateTime?
  dataSaleOptOut           Boolean  @default(false)
  defaultAddressId String? @unique; defaultAddress CustomerAddress? @relation("CustomerDefaultAddress", fields: [defaultAddressId], references: [id], onDelete: SetNull)
  numberOfOrders           Int      @default(0)           // denormalized
  amountSpent              Int      @default(0)           // denormalized
  lastOrderId              String?
  lastOrderAt              DateTime?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  addresses CustomerAddress[] @relation("CustomerAddresses"); orders Order[]; draftOrders DraftOrder[]; carts Cart[]
  giftCards GiftCard[] @relation("GiftCardOwner"); discountCustomers DiscountCustomer[]; discountUsages DiscountUsage[]
  @@unique([storeId, email]); @@unique([storeId, phone]); @@unique([storeId, userId])
  @@index([storeId, lastName, firstName]); @@index([storeId, createdAt(sort: Desc)]); @@index([tags], type: Gin)
}

model CustomerAddress {               // mutable address-book entry
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  customerId String; customer Customer @relation("CustomerAddresses", fields: [customerId], references: [id], onDelete: Cascade)
  firstName lastName company address1 address2 city province provinceCode country zip phone String?; countryCode String? @db.Char(2)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  defaultOf Customer? @relation("CustomerDefaultAddress")
  @@index([customerId]); @@index([storeId])
}

model MailingAddress {                // immutable snapshot for Order / DraftOrder / Cart / FulfillmentOrder destination
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  firstName lastName company address1 address2 city province provinceCode country zip phone String?; countryCode String? @db.Char(2)
  latitude Int?; longitude Int?
  createdAt DateTime @default(now())
  ordersBilling Order[] @relation("OrderBillingAddress"); ordersShipping Order[] @relation("OrderShippingAddress")
  draftsBilling DraftOrder[] @relation("DraftOrderBillingAddress"); draftsShipping DraftOrder[] @relation("DraftOrderShippingAddress")
  cartsBilling Cart[] @relation("CartBillingAddress"); cartsShipping Cart[] @relation("CartShippingAddress")
  fulfillmentOrderDestinations FulfillmentOrder[]
  @@index([storeId])
}
```

### A.6 Orders: order, line items, tax/shipping lines, applied discounts, transactions

```prisma
enum OrderFinancialStatus { PENDING AUTHORIZED PARTIALLY_PAID PAID PARTIALLY_REFUNDED REFUNDED VOIDED }
enum OrderFulfillmentStatus { UNFULFILLED PARTIALLY_FULFILLED FULFILLED ON_HOLD SCHEDULED }
enum OrderCancelReason { CUSTOMER DECLINED FRAUD INVENTORY OTHER STAFF }
enum DeliveryMethodType { SHIPPING PICK_UP LOCAL NONE }
enum DiscountApplicationType { AUTOMATIC DISCOUNT_CODE MANUAL }
enum DiscountClass { PRODUCT ORDER SHIPPING }
enum DiscountApplicationAllocationMethod { ACROSS EACH }
enum DiscountApplicationTargetSelection { ALL ENTITLED EXPLICIT }
enum DiscountApplicationTargetType { LINE_ITEM SHIPPING_LINE }
enum PricingValueType { PERCENTAGE FIXED_AMOUNT }
enum OrderTransactionKind { AUTHORIZATION CAPTURE SALE VOID REFUND }
enum OrderTransactionStatus { PENDING SUCCESS FAILURE ERROR AWAITING_RESPONSE UNKNOWN }

model Order {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  number                        Int                           // per store, starts 1001
  name                          String                        // "#1001"
  confirmationNumber            String?
  statusPageToken               String   @unique @default(uuid(7))   // /orders/{token}
  customerId String?; customer Customer? @relation(fields: [customerId], references: [id], onDelete: SetNull)
  email String?; phone String?; customerLocale String?
  customerAcceptsMarketing      Boolean  @default(false)
  billingAddressId String?; billingAddress MailingAddress? @relation("OrderBillingAddress", fields: [billingAddressId], references: [id], onDelete: SetNull)
  shippingAddressId String?; shippingAddress MailingAddress? @relation("OrderShippingAddress", fields: [shippingAddressId], references: [id], onDelete: SetNull)
  currencyCode                  String   @db.Char(3)
  presentmentCurrencyCode       String   @db.Char(3)          // = currencyCode in v1
  presentmentExchangeRate       Decimal? @db.Decimal(18, 6)   // not micros in an Int: USD→VND overflows int4
  financialStatus               OrderFinancialStatus
  fulfillmentStatus             OrderFulfillmentStatus @default(UNFULFILLED)
  confirmed                     Boolean  @default(true)
  test                          Boolean  @default(false)      // Stripe livemode = false
  taxesIncluded                 Boolean
  taxExempt                     Boolean  @default(false)
  requiresShipping              Boolean
  // amounts at creation
  totalLineItemsPrice Int; subtotalPrice Int; totalDiscounts Int; cartDiscountAmount Int; totalShippingPrice Int; totalTax Int; totalPrice Int; totalWeightGrams Int @default(0)
  // current amounts (after refunds)
  currentSubtotalPrice Int; currentTotalDiscounts Int; currentShippingPrice Int; currentTotalTax Int; currentTotalPrice Int; currentTotalWeightGrams Int @default(0)
  // payment aggregates derived from OrderTransaction (same DB tx)
  totalReceived Int @default(0); totalRefunded Int @default(0); totalRefundedShipping Int @default(0); totalCapturable Int @default(0); totalOutstanding Int; netPayment Int @default(0); refundDiscrepancy Int @default(0)
  // lifecycle
  processedAt DateTime @default(now()); cancelledAt DateTime?; cancelReason OrderCancelReason?; cancellationStaffNote String?; closedAt DateTime?
  // context
  note String?; customAttributes Json @default("[]"); tags String[] @default([]); poNumber String?
  sourceName String @default("web"); sourceIdentifier String?; clientIp String?; landingSite String?; referringSite String?
  paymentGatewayNames String[] @default([])
  cartId String? @unique; cart Cart? @relation(fields: [cartId], references: [id], onDelete: SetNull)
  draftOrderId String? @unique; draftOrder DraftOrder? @relation(fields: [draftOrderId], references: [id], onDelete: SetNull)
  createdByUserId String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lineItems LineItem[]; shippingLines ShippingLine[]; taxLines TaxLine[]; discountApplications DiscountApplication[]; discountAllocations DiscountAllocation[]
  transactions OrderTransaction[]; fulfillmentOrders FulfillmentOrder[]; fulfillments Fulfillment[]; refunds Refund[]
  giftCardsIssued GiftCard[]; giftCardTransactions GiftCardTransaction[]; discountUsages DiscountUsage[]; storefrontEvents StorefrontEvent[]
  @@unique([storeId, number])
  @@index([storeId, createdAt(sort: Desc)]); @@index([storeId, customerId, createdAt(sort: Desc)])
  @@index([storeId, financialStatus]); @@index([storeId, fulfillmentStatus]); @@index([storeId, email]); @@index([storeId, closedAt]); @@index([storeId, cancelledAt])
  @@index([tags], type: Gin)
}

model LineItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  variantId String?; variant ProductVariant? @relation(fields: [variantId], references: [id], onDelete: SetNull)
  productId String?; product Product? @relation(fields: [productId], references: [id], onDelete: SetNull)
  title String; variantTitle String?; name String; sku String?; vendor String?; imageUrl String?
  quantity          Int
  currentQuantity   Int                           // quantity − refundedQuantity
  refundedQuantity  Int      @default(0)
  fulfilledQuantity Int      @default(0)
  originalUnitPrice Int
  originalTotal     Int
  totalDiscount     Int      @default(0)          // PRODUCT-class allocations only
  discountedTotal   Int
  taxable Boolean @default(true); requiresShipping Boolean @default(true); isGiftCard Boolean @default(false)
  weightGrams       Int      @default(0)
  customAttributes  Json     @default("[]")
  createdAt         DateTime @default(now())
  taxLines TaxLine[]; discountAllocations DiscountAllocation[]; fulfillmentLineItems FulfillmentLineItem[]; fulfillmentOrderLineItems FulfillmentOrderLineItem[]; refundLineItems RefundLineItem[]; giftCards GiftCard[]
  @@index([orderId]); @@index([storeId, variantId]); @@index([storeId, productId])
}

model TaxLine {                       // on a line item or shipping line
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  lineItemId String?; lineItem LineItem? @relation(fields: [lineItemId], references: [id], onDelete: Cascade)
  shippingLineId String?; shippingLine ShippingLine? @relation(fields: [shippingLineId], references: [id], onDelete: Cascade)
  title     String                    // "VAT"
  ratePpm   Int                       // 0.20 → 200000
  price     Int
  source    String   @default("store_rate")
  taxRateId String?
  @@index([orderId]); @@index([lineItemId]); @@index([shippingLineId]); @@index([storeId])
}

model ShippingLine {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  title                  String
  code                   String?
  source                 String   @default("shopify")   // "custom" for draft orders
  custom                 Boolean  @default(false)
  shippingRateHandle     String?                        // method definition ids or "pickup:<locationId>"
  deliveryMethodType     DeliveryMethodType @default(SHIPPING)
  pickupLocationId String?; pickupLocation Location? @relation(fields: [pickupLocationId], references: [id], onDelete: SetNull)
  originalPrice          Int
  discountedPrice        Int                            // after SHIPPING-class discounts
  currentDiscountedPrice Int                            // after refunds
  phone                  String?
  isRemoved              Boolean  @default(false)
  taxLines TaxLine[]; discountAllocations DiscountAllocation[]; refundShippingLines RefundShippingLine[]
  @@index([orderId]); @@index([storeId])
}

model DiscountApplication {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  index            Int                                 // application order
  type             DiscountApplicationType
  discountId String?; discount Discount? @relation(fields: [discountId], references: [id], onDelete: SetNull)
  title String?; code String?; description String?
  discountClass    DiscountClass
  allocationMethod DiscountApplicationAllocationMethod
  targetSelection  DiscountApplicationTargetSelection
  targetType       DiscountApplicationTargetType
  valueType        PricingValueType
  percentageBps Int?; amount Int?
  totalAllocated   Int
  allocations      DiscountAllocation[]
  @@unique([orderId, index]); @@index([storeId, discountId])
}

model DiscountAllocation {            // per application × line (or shipping line); basis for refund proration
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  discountApplicationId String; discountApplication DiscountApplication @relation(fields: [discountApplicationId], references: [id], onDelete: Cascade)
  lineItemId String?; lineItem LineItem? @relation(fields: [lineItemId], references: [id], onDelete: Cascade)
  shippingLineId String?; shippingLine ShippingLine? @relation(fields: [shippingLineId], references: [id], onDelete: Cascade)
  allocatedAmount Int
  refundedAmount  Int @default(0)
  @@unique([discountApplicationId, lineItemId]); @@unique([discountApplicationId, shippingLineId]); @@index([lineItemId]); @@index([storeId])
}

// OrderTransaction and the fulfillment / refund / draft-order models are in A.7–A.9 below.
```

### A.7 OrderTransaction, fulfillment orders, fulfillments

```prisma
enum FulfillmentOrderStatus { OPEN IN_PROGRESS SCHEDULED ON_HOLD INCOMPLETE CLOSED CANCELLED }
enum FulfillmentHoldReason { AWAITING_PAYMENT INVENTORY_OUT_OF_STOCK INCORRECT_ADDRESS HIGH_RISK_OF_FRAUD AWAITING_RETURN_ITEMS OTHER }
enum FulfillmentStatus { SUCCESS CANCELLED ERROR FAILURE }
enum FulfillmentDisplayStatus { FULFILLED IN_TRANSIT OUT_FOR_DELIVERY ATTEMPTED_DELIVERY DELIVERED READY_FOR_PICKUP PICKED_UP FAILURE CANCELED LABEL_PRINTED }
enum FulfillmentEventStatus { LABEL_PRINTED LABEL_PURCHASED CONFIRMED IN_TRANSIT OUT_FOR_DELIVERY ATTEMPTED_DELIVERY DELIVERED READY_FOR_PICKUP PICKED_UP FAILURE }

model OrderTransaction {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  parentTransactionId String?; parent OrderTransaction? @relation("TransactionChildren", fields: [parentTransactionId], references: [id], onDelete: SetNull); children OrderTransaction[] @relation("TransactionChildren")
  kind                       OrderTransactionKind
  status                     OrderTransactionStatus
  amount                     Int
  currencyCode               String   @db.Char(3)
  gateway                    String                              // "stripe" | "manual" | "gift_card"
  formattedGateway           String                              // "Stripe", provider name, "Gift card"
  manualPaymentGateway       Boolean  @default(false)
  paymentProviderId          String?
  giftCardId String?; giftCard GiftCard? @relation(fields: [giftCardId], references: [id], onDelete: SetNull)
  refundId String?; refund Refund? @relation(fields: [refundId], references: [id], onDelete: SetNull)
  stripePaymentIntentId String?; stripeChargeId String?; stripeBalanceTransactionId String?; stripeRefundId String? @unique
  paymentDetails             Json?                               // { brand, last4, expMonth, expYear, wallet }
  accountNumber              String?                             // "•••• 4242"
  authorizationCode          String?
  authorizationExpiresAt     DateTime?
  errorCode                  String?
  message                    String?
  test                       Boolean  @default(false)
  receiptJson                Json?
  processedAt                DateTime @default(now())
  createdByUserId            String?
  createdAt                  DateTime @default(now())
  @@index([orderId, createdAt]); @@index([storeId, kind, status]); @@index([stripePaymentIntentId])
}

model FulfillmentOrder {              // one per (assigned location, delivery method) at order creation
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  status             FulfillmentOrderStatus @default(OPEN)
  assignedLocationId String; assignedLocation Location @relation(fields: [assignedLocationId], references: [id])
  destinationId String?; destination MailingAddress? @relation(fields: [destinationId], references: [id], onDelete: SetNull)
  destinationEmail   String?
  deliveryMethodType DeliveryMethodType @default(SHIPPING)
  deliveryMethodName String?
  fulfillAt          DateTime?                                   // SCHEDULED
  fulfillBy          DateTime?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lineItems FulfillmentOrderLineItem[]; holds FulfillmentHold[]; fulfillments Fulfillment[]
  @@index([orderId]); @@index([storeId, status]); @@index([storeId, assignedLocationId, status])
}

model FulfillmentOrderLineItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  fulfillmentOrderId String; fulfillmentOrder FulfillmentOrder @relation(fields: [fulfillmentOrderId], references: [id], onDelete: Cascade)
  lineItemId String; lineItem LineItem @relation(fields: [lineItemId], references: [id], onDelete: Cascade)
  inventoryItemId String?; inventoryItem InventoryItem? @relation(fields: [inventoryItemId], references: [id], onDelete: SetNull)
  totalQuantity     Int
  remainingQuantity Int
  @@unique([fulfillmentOrderId, lineItemId]); @@index([storeId])
}

model FulfillmentHold {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  fulfillmentOrderId String; fulfillmentOrder FulfillmentOrder @relation(fields: [fulfillmentOrderId], references: [id], onDelete: Cascade)
  reason      FulfillmentHoldReason
  reasonNotes String?
  heldByUserId String?
  releasedAt  DateTime?
  createdAt   DateTime @default(now())
  @@index([fulfillmentOrderId, releasedAt]); @@index([storeId])
}

model Fulfillment {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  fulfillmentOrderId String; fulfillmentOrder FulfillmentOrder @relation(fields: [fulfillmentOrderId], references: [id], onDelete: Cascade)
  locationId String; location Location @relation(fields: [locationId], references: [id])
  name           String                                          // "#1001.1"
  status         FulfillmentStatus @default(SUCCESS)
  displayStatus  FulfillmentDisplayStatus @default(FULFILLED)
  notifyCustomer Boolean  @default(true)
  totalQuantity  Int
  estimatedDeliveryAt DateTime?; deliveredAt DateTime?; inTransitAt DateTime?
  createdByUserId String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lineItems FulfillmentLineItem[]; trackingInfo FulfillmentTrackingInfo[]; events FulfillmentEvent[]
  @@index([orderId]); @@index([storeId, createdAt(sort: Desc)])
}

model FulfillmentLineItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  fulfillmentId String; fulfillment Fulfillment @relation(fields: [fulfillmentId], references: [id], onDelete: Cascade)
  lineItemId String; lineItem LineItem @relation(fields: [lineItemId], references: [id], onDelete: Cascade)
  quantity Int
  @@unique([fulfillmentId, lineItemId]); @@index([storeId])
}

model FulfillmentTrackingInfo {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  fulfillmentId String; fulfillment Fulfillment @relation(fields: [fulfillmentId], references: [id], onDelete: Cascade)
  company String?; number String?; url String?
  @@index([fulfillmentId]); @@index([storeId])
}

model FulfillmentEvent {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  fulfillmentId String; fulfillment Fulfillment @relation(fields: [fulfillmentId], references: [id], onDelete: Cascade)
  status     FulfillmentEventStatus
  happenedAt DateTime @default(now())
  message String?; city String?; province String?; country String?; zip String?; address1 String?
  estimatedDeliveryAt DateTime?
  createdAt  DateTime @default(now())
  @@index([fulfillmentId, happenedAt]); @@index([storeId])
}
```

### A.8 Refunds

```prisma
enum RefundLineItemRestockType { CANCEL RETURN NO_RESTOCK }
enum OrderAdjustmentKind { REFUND_DISCREPANCY SHIPPING_REFUND }

model Refund {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  note            String?
  notifyCustomer  Boolean  @default(true)
  totalRefunded   Int      @default(0)                           // Σ SUCCESS refund transactions
  processedAt     DateTime?
  createdByUserId String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lineItems RefundLineItem[]; shippingLines RefundShippingLine[]; adjustments OrderAdjustment[]; transactions OrderTransaction[]; giftCardTransactions GiftCardTransaction[]
  @@index([orderId]); @@index([storeId, createdAt(sort: Desc)])
}

model RefundLineItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  refundId String; refund Refund @relation(fields: [refundId], references: [id], onDelete: Cascade)
  lineItemId String; lineItem LineItem @relation(fields: [lineItemId], references: [id], onDelete: Cascade)
  quantity    Int
  restockType RefundLineItemRestockType
  restocked   Boolean  @default(false)
  locationId String?; location Location? @relation(fields: [locationId], references: [id], onDelete: SetNull)
  price       Int                                                // unit, after all discounts
  subtotal    Int
  totalTax    Int
  @@unique([refundId, lineItemId]); @@index([storeId])
}

model RefundShippingLine {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  refundId String; refund Refund @relation(fields: [refundId], references: [id], onDelete: Cascade)
  shippingLineId String; shippingLine ShippingLine @relation(fields: [shippingLineId], references: [id], onDelete: Cascade)
  subtotalAmount Int
  taxAmount      Int
  @@unique([refundId, shippingLineId]); @@index([storeId])
}

model OrderAdjustment {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  refundId String; refund Refund @relation(fields: [refundId], references: [id], onDelete: Cascade)
  kind      OrderAdjustmentKind
  amount    Int                                                  // signed; refund total − suggested total
  taxAmount Int      @default(0)
  reason    String?
  createdAt DateTime @default(now())
  @@index([refundId]); @@index([storeId])
}
```

### A.9 Draft orders

```prisma
enum DraftOrderStatus { OPEN INVOICE_SENT COMPLETED }

model DraftOrder {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  number Int; name String                                        // "#D1"
  status DraftOrderStatus @default(OPEN)
  customerId String?; customer Customer? @relation(fields: [customerId], references: [id], onDelete: SetNull)
  email String?; phone String?; note String?; tags String[] @default([]); customAttributes Json @default("[]"); poNumber String?
  billingAddressId String?; billingAddress MailingAddress? @relation("DraftOrderBillingAddress", fields: [billingAddressId], references: [id], onDelete: SetNull)
  shippingAddressId String?; shippingAddress MailingAddress? @relation("DraftOrderShippingAddress", fields: [shippingAddressId], references: [id], onDelete: SetNull)
  taxExempt                    Boolean  @default(false)
  appliedDiscountTitle String?; appliedDiscountValueType PricingValueType?; appliedDiscountValue Int?; appliedDiscountAmount Int?   // order-level manual discount
  shippingLineTitle String?; shippingLinePrice Int?; shippingLineCustom Boolean @default(false); shippingRateHandle String?
  paymentTerms                 String?                           // "due_on_receipt" | "due_on_fulfillment" | "net_30" …
  subtotalPrice Int @default(0); totalDiscounts Int @default(0); totalShippingPrice Int @default(0); totalTax Int @default(0); totalPrice Int @default(0)
  currencyCode                 String   @db.Char(3)
  totalWeightGrams             Int      @default(0)
  invoiceToken                 String   @unique @default(uuid(7))   // /invoices/{token}
  invoiceSentAt                DateTime?
  invoiceEmailTemplateSubject  String?
  reserveInventoryUntil        DateTime?
  visibleToCustomer            Boolean  @default(true)
  allowDiscountCodesInCheckout Boolean  @default(false)
  acceptAutomaticDiscounts     Boolean  @default(false)
  completedAt                  DateTime?
  createdByUserId              String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lineItems DraftOrderLineItem[]; order Order?; reservations InventoryReservation[]; carts Cart[]
  @@unique([storeId, number]); @@index([storeId, status, updatedAt(sort: Desc)]); @@index([storeId, customerId])
}

model DraftOrderLineItem {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  draftOrderId String; draftOrder DraftOrder @relation(fields: [draftOrderId], references: [id], onDelete: Cascade)
  variantId String?; variant ProductVariant? @relation(fields: [variantId], references: [id], onDelete: SetNull)
  productId String?; product Product? @relation(fields: [productId], references: [id], onDelete: SetNull)
  custom                   Boolean  @default(false)
  title String; variantTitle String?; name String; sku String?; vendor String?
  quantity                 Int
  originalUnitPrice        Int
  priceOverridden          Boolean  @default(false)
  appliedDiscountTitle String?; appliedDiscountValueType PricingValueType?; appliedDiscountValue Int?; appliedDiscountAmount Int?
  discountedTotal          Int
  taxable Boolean @default(true); requiresShipping Boolean @default(true); weightGrams Int @default(0)
  customAttributes         Json     @default("[]")
  position                 Int      @default(0)
  @@index([draftOrderId]); @@index([storeId])
}
```

### A.10 Cart / checkout and Stripe webhook idempotency

```prisma
enum CartStatus { ACTIVE COMPLETED EXPIRED MERGED }
enum RecoveryEmailState { NOT_SENT SCHEDULED SENT SUPPRESSED }
enum StripeWebhookEventStatus { RECEIVED PROCESSED FAILED IGNORED }

model Cart {                          // carries the checkout; abandoned checkout = checkoutStartedAt set and no orderId
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)   // id = cart token (httpOnly cookie)
  status                     CartStatus @default(ACTIVE)
  customerId String?; customer Customer? @relation(fields: [customerId], references: [id], onDelete: SetNull)
  visitorId                  String?
  email String?; phone String?; countryCode String? @db.Char(2); customerLocale String?
  acceptsMarketing           Boolean  @default(false)
  note                       String?
  attributes                 Json     @default("[]")
  billingAddressId String?; billingAddress MailingAddress? @relation("CartBillingAddress", fields: [billingAddressId], references: [id], onDelete: SetNull)
  shippingAddressId String?; shippingAddress MailingAddress? @relation("CartShippingAddress", fields: [shippingAddressId], references: [id], onDelete: SetNull)
  billingSameAsShipping      Boolean  @default(true)
  saveAddressToCustomer      Boolean  @default(true)
  selectedDeliveryHandle String?; selectedDeliveryMethodType DeliveryMethodType?; selectedDeliveryTitle String?; selectedDeliveryPrice Int?
  pickupLocationId String?; pickupLocation Location? @relation(fields: [pickupLocationId], references: [id], onDelete: SetNull)
  paymentProviderId String?; paymentProvider PaymentProvider? @relation(fields: [paymentProviderId], references: [id], onDelete: SetNull)
  stripePaymentIntentId      String?  @unique
  stripePaymentIntentStatus  String?
  paymentStartedAt           DateTime?
  pricingSnapshot            Json?                             // frozen pricing used for the PI
  pricingHash                String?
  subtotalAmount Int @default(0); totalDiscountAmount Int @default(0); totalShippingAmount Int @default(0); totalTaxAmount Int @default(0); totalAmount Int @default(0); totalQuantity Int @default(0)
  currencyCode               String   @db.Char(3)
  checkoutStartedAt DateTime?; contactInfoSubmittedAt DateTime?; shippingInfoSubmittedAt DateTime?; paymentInfoSubmittedAt DateTime?
  lastActivityAt             DateTime @default(now())
  expiresAt                  DateTime?
  completedAt                DateTime?
  orderId String? @unique; order Order?                        // set exactly once by convertCartToOrder
  draftOrderId String?; draftOrder DraftOrder? @relation(fields: [draftOrderId], references: [id], onDelete: SetNull)
  recoveryToken              String   @unique @default(uuid(7))   // /checkouts/recover/{token}
  recoveryEmailState         RecoveryEmailState @default(NOT_SENT)
  recoveryEmailSentAt DateTime?; recoveredAt DateTime?
  landingSite String?; referringSite String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  lines CartLine[]; discountCodes CartDiscountCode[]; appliedGiftCards CartAppliedGiftCard[]; reservations InventoryReservation[]; storefrontEvents StorefrontEvent[]
  @@index([storeId, customerId]); @@index([storeId, status, checkoutStartedAt]); @@index([storeId, status, lastActivityAt]); @@index([storeId, expiresAt])
}

model CartLine {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  cartId String; cart Cart @relation(fields: [cartId], references: [id], onDelete: Cascade)
  variantId String; variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Cascade)
  quantity      Int
  attributes    Json     @default("[]")
  attributesKey String   @default("")                          // canonical hash of attributes
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([cartId, variantId, attributesKey]); @@index([cartId]); @@index([storeId])
}

model CartDiscountCode {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  cartId String; cart Cart @relation(fields: [cartId], references: [id], onDelete: Cascade)
  code       String
  applicable Boolean  @default(false)                          // re-evaluated on every pricing pass
  discountId String?
  position   Int      @default(0)
  createdAt  DateTime @default(now())
  @@unique([cartId, code]); @@index([storeId])
}

model CartAppliedGiftCard {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  cartId String; cart Cart @relation(fields: [cartId], references: [id], onDelete: Cascade)
  giftCardId String; giftCard GiftCard @relation(fields: [giftCardId], references: [id], onDelete: Cascade)
  amountUsed     Int
  balanceAtApply Int
  createdAt      DateTime @default(now())
  @@unique([cartId, giftCardId]); @@index([storeId])
}

model StripeWebhookEvent {           // PK = Stripe event.id, global by nature
  id              String   @id
  storeId String?; store Store? @relation(fields: [storeId], references: [id], onDelete: SetNull)
  stripeAccountId String?
  type            String
  livemode        Boolean
  apiVersion      String?
  payload         Json
  status          StripeWebhookEventStatus @default(RECEIVED)
  attempts        Int      @default(0)
  error           String?
  orderId         String?
  receivedAt      DateTime @default(now())
  processedAt     DateTime?
  @@index([status, receivedAt]); @@index([type, receivedAt]); @@index([storeId])
}
```

### A.11 Discounts

```prisma
enum DiscountMethod { CODE AUTOMATIC }
enum DiscountType { BASIC BXGY FREE_SHIPPING }
enum DiscountItemsType { ALL PRODUCTS COLLECTIONS }
enum DiscountCustomerSelectionType { ALL CUSTOMERS }
enum DiscountMinimumRequirementType { NONE SUBTOTAL QUANTITY }
enum DiscountCustomerBuysValueType { QUANTITY PURCHASE_AMOUNT }
enum DiscountDestinationSelectionType { ALL COUNTRIES }
enum DiscountItemRole { CUSTOMER_GETS CUSTOMER_BUYS }

model Discount {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  title                         String
  method                        DiscountMethod
  type                          DiscountType
  discountClass                 DiscountClass                  // BASIC→PRODUCT|ORDER, BXGY→PRODUCT, FREE_SHIPPING→SHIPPING
  startsAt                      DateTime @default(now())
  endsAt                        DateTime?
  usageLimit                    Int?
  usageCount                    Int      @default(0)
  appliesOncePerCustomer        Boolean  @default(false)
  usesPerOrderLimit             Int?                           // BXGY
  combinesWithOrderDiscounts Boolean @default(false); combinesWithProductDiscounts Boolean @default(false); combinesWithShippingDiscounts Boolean @default(false)
  customerSelectionType         DiscountCustomerSelectionType @default(ALL)
  minimumRequirementType        DiscountMinimumRequirementType @default(NONE)
  minimumSubtotal Int?; minimumQuantity Int?
  customerGetsItemsType         DiscountItemsType @default(ALL)
  valueType                     PricingValueType?              // null for FREE_SHIPPING
  percentageBps Int?; amount Int?
  appliesOnEachItem             Boolean  @default(false)
  customerGetsQuantity          Int?                           // BXGY
  customerBuysItemsType DiscountItemsType?; customerBuysValueType DiscountCustomerBuysValueType?; customerBuysQuantity Int?; customerBuysAmount Int?
  maximumShippingPrice          Int?
  destinationSelectionType      DiscountDestinationSelectionType @default(ALL)
  destinationCountryCodes       String[] @default([])
  includeRestOfWorld            Boolean  @default(false)
  totalSales                    Int      @default(0)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  codes DiscountRedeemCode[]; items DiscountItem[]; customers DiscountCustomer[]; usages DiscountUsage[]; applications DiscountApplication[]
  @@index([storeId, method, startsAt, endsAt]); @@index([storeId, updatedAt(sort: Desc)])
}

model DiscountRedeemCode {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  discountId String; discount Discount @relation(fields: [discountId], references: [id], onDelete: Cascade)
  code           String
  codeNormalized String                                        // upper/trimmed
  usageCount     Int      @default(0)
  createdAt      DateTime @default(now())
  usages         DiscountUsage[]
  @@unique([storeId, codeNormalized]); @@index([discountId])
}

model DiscountItem {                  // entitled (customerGets) and prerequisite (customerBuys) products / variants / collections
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  discountId String; discount Discount @relation(fields: [discountId], references: [id], onDelete: Cascade)
  role         DiscountItemRole
  productId String?; product Product? @relation(fields: [productId], references: [id], onDelete: Cascade)
  variantId String?; variant ProductVariant? @relation(fields: [variantId], references: [id], onDelete: Cascade)
  collectionId String?; collection Collection? @relation(fields: [collectionId], references: [id], onDelete: Cascade)
  @@unique([discountId, role, productId]); @@unique([discountId, role, variantId]); @@unique([discountId, role, collectionId])
  @@index([productId]); @@index([variantId]); @@index([collectionId]); @@index([storeId])
}

model DiscountCustomer {
  storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  discountId String; discount Discount @relation(fields: [discountId], references: [id], onDelete: Cascade)
  customerId String; customer Customer @relation(fields: [customerId], references: [id], onDelete: Cascade)
  @@id([discountId, customerId]); @@index([customerId]); @@index([storeId])
}

model DiscountUsage {                 // one per (discount, order)
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  discountId String; discount Discount @relation(fields: [discountId], references: [id], onDelete: Cascade)
  redeemCodeId String?; redeemCode DiscountRedeemCode? @relation(fields: [redeemCodeId], references: [id], onDelete: SetNull)
  orderId String; order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  customerId String?; customer Customer? @relation(fields: [customerId], references: [id], onDelete: SetNull)
  email     String?
  createdAt DateTime @default(now())
  @@unique([discountId, orderId]); @@index([discountId, customerId]); @@index([discountId, email]); @@index([storeId])
}
```

### A.12 Gift cards

```prisma
enum GiftCardTransactionKind { CREDIT DEBIT }

model GiftCard {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  codeHash               String                                // sha256(code); only last 4 exposed
  lastCharacters         String   @db.Char(4)
  initialValue Int; balance Int; currencyCode String @db.Char(3)
  enabled                Boolean  @default(true)
  expiresOn              DateTime? @db.Date
  note String?; templateSuffix String?
  customerId String?; customer Customer? @relation("GiftCardOwner", fields: [customerId], references: [id], onDelete: SetNull)
  orderId String?; order Order? @relation(fields: [orderId], references: [id], onDelete: SetNull)
  lineItemId String?; lineItem LineItem? @relation(fields: [lineItemId], references: [id], onDelete: SetNull)
  recipientEmail String?; recipientPreferredName String?; recipientMessage String?; sendNotificationAt DateTime?; notificationSentAt DateTime?
  deactivatedAt DateTime?; createdByUserId String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  transactions GiftCardTransaction[]; orderTransactions OrderTransaction[]; cartApplications CartAppliedGiftCard[]
  @@unique([storeId, codeHash]); @@index([storeId, customerId]); @@index([storeId, lastCharacters])
}

model GiftCardTransaction {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  giftCardId String; giftCard GiftCard @relation(fields: [giftCardId], references: [id], onDelete: Cascade)
  kind        GiftCardTransactionKind
  amount      Int                                              // positive; kind gives direction
  note        String?
  orderId String?; order Order? @relation(fields: [orderId], references: [id], onDelete: SetNull)
  refundId String?; refund Refund? @relation(fields: [refundId], references: [id], onDelete: SetNull)
  processedAt DateTime @default(now()); createdAt DateTime @default(now())
  @@index([giftCardId, createdAt]); @@index([storeId])
}
```

### A.13 Metafields and metaobjects

```prisma
enum MetafieldOwnerType { PRODUCT PRODUCTVARIANT COLLECTION CUSTOMER ORDER DRAFTORDER PAGE BLOG ARTICLE SHOP LOCATION MARKET DISCOUNT }
enum MetaobjectPublishStatus { ACTIVE DRAFT }

model MetafieldDefinition {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  ownerType MetafieldOwnerType; namespace String; key String; name String; description String?
  type                     String                              // "single_line_text_field", "list.product_reference", …
  validations              Json     @default("[]")
  pinnedPosition           Int?
  storefrontAccess         Boolean  @default(true)
  useAsCollectionCondition Boolean  @default(false)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  metafields Metafield[]
  @@unique([storeId, ownerType, namespace, key])
}

model Metafield {                     // polymorphic owner (no FK); owner deletion enqueues METAFIELD_CLEANUP
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  ownerType MetafieldOwnerType; ownerId String; namespace String; key String; type String
  value        String                                          // always a string; parsed at read
  definitionId String?; definition MetafieldDefinition? @relation(fields: [definitionId], references: [id], onDelete: SetNull)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([storeId, ownerType, ownerId, namespace, key]); @@index([storeId, ownerType, ownerId]); @@index([storeId, namespace, key])
}

model MetaobjectDefinition {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type String; name String; description String?; displayNameKey String?
  storefrontAccess Boolean @default(true); publishable Boolean @default(false); renderable Boolean @default(false)
  metaTitleKey String?; metaDescriptionKey String?; onlineStoreEnabled Boolean @default(false); onlineStoreUrlHandle String?; canCreateRedirects Boolean @default(false)
  createdByUserId String?; createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  fieldDefinitions MetaobjectFieldDefinition[]; metaobjects Metaobject[]
  @@unique([storeId, type])
}

model MetaobjectFieldDefinition {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  definitionId String; definition MetaobjectDefinition @relation(fields: [definitionId], references: [id], onDelete: Cascade)
  key String; name String; description String?; type String; required Boolean @default(false); validations Json @default("[]"); position Int @default(0)
  @@unique([definitionId, key]); @@index([storeId])
}

model Metaobject {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  definitionId String; definition MetaobjectDefinition @relation(fields: [definitionId], references: [id], onDelete: Cascade)
  handle String; displayName String
  fields         Json     @default("{}")                      // { key: stringValue }
  publishStatus  MetaobjectPublishStatus @default(ACTIVE)
  templateSuffix String?; createdByUserId String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([definitionId, handle]); @@index([storeId, definitionId, updatedAt(sort: Desc)])
}
```

### A.14 Delivery profiles, zones, rates

```prisma
enum DeliveryConditionField { TOTAL_PRICE TOTAL_WEIGHT }
enum DeliveryConditionOperator { GREATER_THAN_OR_EQUAL_TO LESS_THAN_OR_EQUAL_TO }
enum DeliveryRateProviderType { RATE_DEFINITION }

model DeliveryProfile {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  name    String
  default Boolean  @default(false)                             // exactly one per store
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  locationGroups DeliveryLocationGroup[]; variants ProductVariant[]
  @@unique([storeId, name])
  // -- migration SQL: CREATE UNIQUE INDEX delivery_profile_one_default ON "DeliveryProfile"("storeId") WHERE "default";
}

model DeliveryLocationGroup {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  profileId String; profile DeliveryProfile @relation(fields: [profileId], references: [id], onDelete: Cascade)
  name String?; createdAt DateTime @default(now())
  locations DeliveryLocationGroupLocation[]; zones DeliveryZone[]
  @@index([profileId]); @@index([storeId])
}

model DeliveryLocationGroupLocation {
  storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  groupId String; group DeliveryLocationGroup @relation(fields: [groupId], references: [id], onDelete: Cascade)
  locationId String; location Location @relation(fields: [locationId], references: [id], onDelete: Cascade)
  profileId String                                             // denormalized: one group per location per profile
  @@id([groupId, locationId]); @@unique([profileId, locationId]); @@index([storeId])
}

model DeliveryZone {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  locationGroupId String; locationGroup DeliveryLocationGroup @relation(fields: [locationGroupId], references: [id], onDelete: Cascade)
  name String; position Int @default(0)
  countries DeliveryZoneCountry[]; methodDefinitions DeliveryMethodDefinition[]
  @@index([locationGroupId]); @@index([storeId])
}

model DeliveryZoneCountry {           // countryCode or restOfWorld, optional province subset
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  zoneId String; zone DeliveryZone @relation(fields: [zoneId], references: [id], onDelete: Cascade)
  locationGroupId String
  countryCode   String?  @db.Char(2)                           // null when restOfWorld
  restOfWorld   Boolean  @default(false)
  provinceCodes String[] @default([])                          // empty = whole country
  @@unique([zoneId, countryCode]); @@index([locationGroupId, countryCode]); @@index([storeId])
}

model DeliveryMethodDefinition {      // a shipping rate
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  zoneId String; zone DeliveryZone @relation(fields: [zoneId], references: [id], onDelete: Cascade)
  name String; description String?; active Boolean @default(true)
  rateProviderType DeliveryRateProviderType @default(RATE_DEFINITION)
  price    Int
  position Int @default(0)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  conditions DeliveryCondition[]
  @@index([zoneId, active, position]); @@index([storeId])
}

model DeliveryCondition {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  methodDefinitionId String; methodDefinition DeliveryMethodDefinition @relation(fields: [methodDefinitionId], references: [id], onDelete: Cascade)
  field DeliveryConditionField; operator DeliveryConditionOperator
  criteriaAmount Int?; criteriaWeightGrams Int?
  @@index([methodDefinitionId]); @@index([storeId])
}
```

### A.15 Tax

```prisma
model TaxRate {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  countryCode  String   @db.Char(2)
  provinceCode String?                                         // null = country-level
  title        String                                          // "VAT", "GST"
  ratePpm      Int                                             // 200000 = 20%
  position     Int      @default(0)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([storeId, countryCode, provinceCode, title]); @@index([storeId, countryCode, provinceCode])
}

model TaxOverride {                   // collection or shipping at a different rate in a region
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  collectionId String?; collection Collection? @relation(fields: [collectionId], references: [id], onDelete: Cascade)
  isShipping   Boolean  @default(false)
  countryCode  String   @db.Char(2)
  provinceCode String?
  ratePpm      Int
  @@index([storeId, countryCode, provinceCode]); @@index([collectionId])
}
```

### A.16 Markets (minimal)

```prisma
enum MarketStatus { ACTIVE DRAFT }

model Market {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  name String; handle String; status MarketStatus @default(DRAFT); primary Boolean @default(false)
  currencyCode       String?  @db.Char(3)                      // display only in v1
  priceAdjustmentBps Int      @default(0)
  subfolderSuffix    String?
  defaultLocale      String   @default("en")
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  regions MarketRegion[]
  @@unique([storeId, handle])
  // -- migration SQL: CREATE UNIQUE INDEX market_one_primary ON "Market"("storeId") WHERE "primary";
}

model MarketRegion {
  storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  marketId String; market Market @relation(fields: [marketId], references: [id], onDelete: Cascade)
  countryCode String @db.Char(2)
  @@id([marketId, countryCode]); @@unique([storeId, countryCode])
}
```

### A.17 Online store content

```prisma
enum MenuItemType { ARTICLE BLOG CATALOG COLLECTION COLLECTIONS CUSTOMER_ACCOUNT_PAGE FRONTPAGE HTTP METAOBJECT PAGE PRODUCT SEARCH SHOP_POLICY }
enum CommentPolicy { AUTO_PUBLISHED CLOSED MODERATED }
enum CommentStatus { PENDING PUBLISHED REMOVED SPAM UNAPPROVED }
enum ShopPolicyType { CONTACT_INFORMATION LEGAL_NOTICE PRIVACY_POLICY REFUND_POLICY SHIPPING_POLICY SUBSCRIPTION_POLICY TERMS_OF_SALE TERMS_OF_SERVICE }

model Menu {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  handle String; title String; isDefault Boolean @default(false)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  items MenuItem[]
  @@unique([storeId, handle])
}

model MenuItem {                      // ≤ 3 levels (app-enforced)
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  menuId String; menu Menu @relation(fields: [menuId], references: [id], onDelete: Cascade)
  parentId String?; parent MenuItem? @relation("MenuItemChildren", fields: [parentId], references: [id], onDelete: Cascade); children MenuItem[] @relation("MenuItemChildren")
  title String; type MenuItemType; url String?; resourceId String?; tags String[] @default([]); position Int
  @@index([menuId, parentId, position]); @@index([storeId])
}

model Page {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  title String; handle String; body String @default(""); isPublished Boolean @default(true); publishedAt DateTime?
  templateSuffix String?; seoTitle String?; seoDescription String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([storeId, handle])
}

model Blog {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  title String; handle String; commentPolicy CommentPolicy @default(CLOSED); templateSuffix String?; seoTitle String?; seoDescription String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  articles Article[]
  @@unique([storeId, handle])
}

model Article {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  blogId String; blog Blog @relation(fields: [blogId], references: [id], onDelete: Cascade)
  title String; handle String; body String @default(""); summary String?; authorName String; authorUserId String?
  imageFileId String?; image MediaFile? @relation(fields: [imageFileId], references: [id], onDelete: SetNull)
  isPublished Boolean @default(false); publishedAt DateTime?; tags String[] @default([]); templateSuffix String?; seoTitle String?; seoDescription String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  comments Comment[]
  @@unique([blogId, handle]); @@index([storeId, publishedAt(sort: Desc)]); @@index([tags], type: Gin)
}

model Comment {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  articleId String; article Article @relation(fields: [articleId], references: [id], onDelete: Cascade)
  authorName String; authorEmail String; body String; bodyHtml String; status CommentStatus @default(PENDING); ip String?; userAgent String?; publishedAt DateTime?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@index([articleId, status, createdAt]); @@index([storeId])
}

model UrlRedirect {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  path String; target String; createdAt DateTime @default(now())
  @@unique([storeId, path])
}

model ShopPolicy {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type ShopPolicyType; title String; body String @default("")
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([storeId, type])
}
```

### A.18 Themes (OS 2.0 JSON templates) and domains

```prisma
enum ThemeRole { MAIN UNPUBLISHED DEVELOPMENT ARCHIVED }
enum ThemeTemplateType { INDEX PRODUCT COLLECTION LIST_COLLECTIONS PAGE BLOG ARTICLE CART SEARCH PASSWORD NOT_FOUND CUSTOMERS_LOGIN CUSTOMERS_ACCOUNT CUSTOMERS_ORDER CUSTOMERS_ADDRESSES GIFT_CARD METAOBJECT }
enum DomainVerificationStatus { PENDING VERIFIED FAILED }

model Theme {                         // one installed instance of a React theme package with its own settings + template JSON
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  name         String
  role         ThemeRole @default(UNPUBLISHED)
  themeKey     String                                          // registered theme package ("dawn")
  themeVersion String
  settingsData Json     @default("{}")                         // settings_data.json "current"
  customCss    String?
  processing Boolean @default(false); processingFailed Boolean @default(false)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  templates ThemeTemplate[]; sectionGroups ThemeSectionGroup[]
  @@index([storeId, role])
  // -- migration SQL: CREATE UNIQUE INDEX theme_one_main ON "Theme"("storeId") WHERE role = 'MAIN';
}

model ThemeTemplate {                 // templates/{type}[.{suffix}].json: { sections: { [id]: { type, settings, blocks, block_order } }, order: [] }
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  themeId String; theme Theme @relation(fields: [themeId], references: [id], onDelete: Cascade)
  templateType ThemeTemplateType
  suffix       String   @default("")
  name         String?
  sectionsJson Json
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([themeId, templateType, suffix]); @@index([storeId])
}

model ThemeSectionGroup {             // sections/{name}-group.json: header / footer / aside
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  themeId String; theme Theme @relation(fields: [themeId], references: [id], onDelete: Cascade)
  name String; json Json; updatedAt DateTime @updatedAt
  @@unique([themeId, name]); @@index([storeId])
}

model Domain {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  host               String   @unique                          // globally unique
  isPrimary          Boolean  @default(false)
  redirectToPrimary  Boolean  @default(true)
  sslEnabled         Boolean  @default(false)
  verificationStatus DomainVerificationStatus @default(PENDING)
  verificationToken  String   @default(uuid(7))                // TXT record value
  vercelDomainAdded  Boolean  @default(false)
  defaultLocale      String   @default("en")
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@index([storeId])
  // -- migration SQL: CREATE UNIQUE INDEX domain_one_primary ON "Domain"("storeId") WHERE "isPrimary";
}
```

### A.19 Notifications

```prisma
enum NotificationKind {
  ORDER_CONFIRMATION ORDER_CANCELLED ORDER_REFUND ORDER_PAYMENT_PENDING_INSTRUCTIONS DRAFT_ORDER_INVOICE ABANDONED_CHECKOUT
  SHIPPING_CONFIRMATION SHIPPING_UPDATE OUT_FOR_DELIVERY DELIVERED READY_FOR_PICKUP PICKED_UP
  GIFT_CARD_CREATED CUSTOMER_LOGIN_CODE CUSTOMER_WELCOME STAFF_NEW_ORDER STAFF_PAYMENT_FAILED
}
enum NotificationChannel { EMAIL }
enum NotificationDeliveryStatus { QUEUED SENT FAILED SUPPRESSED }

model NotificationTemplate {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  kind NotificationKind; channel NotificationChannel @default(EMAIL); enabled Boolean @default(true)
  subject String?; body String?                                // null → built-in default
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@unique([storeId, kind, channel])
}

model NotificationDelivery {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  kind NotificationKind; channel NotificationChannel @default(EMAIL); recipient String; subject String
  status NotificationDeliveryStatus @default(QUEUED); providerMessageId String?; error String?
  orderId String?; customerId String?; cartId String?; jobId String?; sentAt DateTime?
  createdAt DateTime @default(now())
  @@index([storeId, createdAt(sort: Desc)]); @@index([storeId, orderId])
}
```

### A.20 Activity log, webhooks, jobs, storefront analytics

```prisma
enum EventSubjectType { ORDER DRAFT_ORDER PRODUCT COLLECTION CUSTOMER DISCOUNT GIFT_CARD PAGE BLOG ARTICLE STORE THEME LOCATION }
enum EventType { BASIC COMMENT }
enum WebhookTopic {
  ORDERS_CREATE ORDERS_UPDATED ORDERS_PAID ORDERS_CANCELLED ORDERS_FULFILLED ORDERS_PARTIALLY_FULFILLED ORDER_TRANSACTIONS_CREATE
  REFUNDS_CREATE FULFILLMENTS_CREATE FULFILLMENTS_UPDATE FULFILLMENT_EVENTS_CREATE
  PRODUCTS_CREATE PRODUCTS_UPDATE PRODUCTS_DELETE VARIANTS_IN_STOCK VARIANTS_OUT_OF_STOCK
  COLLECTIONS_CREATE COLLECTIONS_UPDATE COLLECTIONS_DELETE
  CUSTOMERS_CREATE CUSTOMERS_UPDATE CUSTOMERS_DELETE CUSTOMERS_EMAIL_MARKETING_CONSENT_UPDATE
  INVENTORY_ITEMS_CREATE INVENTORY_ITEMS_UPDATE INVENTORY_ITEMS_DELETE INVENTORY_LEVELS_UPDATE INVENTORY_LEVELS_CONNECT INVENTORY_LEVELS_DISCONNECT
  CHECKOUTS_CREATE CHECKOUTS_UPDATE CARTS_CREATE CARTS_UPDATE
  DRAFT_ORDERS_CREATE DRAFT_ORDERS_UPDATE DRAFT_ORDERS_DELETE
  DISCOUNTS_CREATE DISCOUNTS_UPDATE DISCOUNTS_DELETE THEMES_PUBLISH SHOP_UPDATE
}
enum WebhookFormat { JSON }
enum WebhookDeliveryStatus { PENDING DELIVERING SUCCEEDED FAILED }
enum JobType { SEND_EMAIL WEBHOOK_DELIVERY COLLECTION_RECOMPUTE ABANDONED_CHECKOUT_SCAN ABANDONED_CHECKOUT_EMAIL GIFT_CARD_ISSUE RESERVATION_EXPIRY CART_CLEANUP METAFIELD_CLEANUP BEST_SELLING_RECOMPUTE STRIPE_EVENT_REPROCESS EXPORT_CSV }
enum JobStatus { PENDING RUNNING SUCCEEDED FAILED CANCELLED }
enum StorefrontEventType { PAGE_VIEW PRODUCT_VIEW COLLECTION_VIEW SEARCH ADD_TO_CART REMOVE_FROM_CART CART_VIEW CHECKOUT_STARTED CHECKOUT_CONTACT_INFO_SUBMITTED CHECKOUT_SHIPPING_INFO_SUBMITTED PAYMENT_INFO_SUBMITTED CHECKOUT_COMPLETED }

model Event {                         // the timeline on orders, products, customers, …
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type            EventType @default(BASIC)
  subjectType     EventSubjectType
  subjectId       String
  action          String                                       // "placed", "paid", "fulfilled", "refunded", "cancelled", "update", "comment", …
  message         String
  arguments       Json     @default("[]")
  attributeToUser Boolean @default(false); attributeToApp Boolean @default(false); userId String?; appTitle String?
  criticalAlert   Boolean  @default(false)
  editedAt DateTime?; deletedAt DateTime?
  createdAt       DateTime @default(now())
  @@index([storeId, subjectType, subjectId, createdAt(sort: Desc)]); @@index([storeId, createdAt(sort: Desc)])
}

model WebhookSubscription {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  topic WebhookTopic; uri String; format WebhookFormat @default(JSON)
  includeFields String[] @default([]); metafieldNamespaces String[] @default([]); filter String?; apiVersion String @default("2026-09")
  sharedSecret String                                          // HMAC-SHA256 → X-Webhook-Hmac-SHA256
  enabled      Boolean  @default(true)
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  deliveries WebhookDelivery[]
  @@unique([storeId, topic, uri])
}

model WebhookDelivery {
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  subscriptionId String; subscription WebhookSubscription @relation(fields: [subscriptionId], references: [id], onDelete: Cascade)
  topic WebhookTopic; eventId String; payload Json
  status WebhookDeliveryStatus @default(PENDING); attempts Int @default(0); lastResponseStatus Int?; lastError String?; nextAttemptAt DateTime?; deliveredAt DateTime?
  createdAt DateTime @default(now())
  @@unique([subscriptionId, eventId]); @@index([storeId, status, nextAttemptAt])
}

model Job {                           // Postgres-backed queue; claim with FOR UPDATE SKIP LOCKED; drained by Vercel Cron + after() kick
  id String @id @default(uuid(7)); storeId String?; store Store? @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type        JobType
  payload     Json     @default("{}")
  status      JobStatus @default(PENDING)
  priority    Int      @default(100)                           // lower runs first
  runAt       DateTime @default(now())
  attempts    Int      @default(0)
  maxAttempts Int      @default(8)                             // backoff 30s·2^attempts
  lockedAt DateTime?; lockedBy String?; lastError String?
  uniqueKey   String?  @unique                                 // dedupe, e.g. "collection_recompute:<storeId>:<collectionId>"
  finishedAt  DateTime?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  @@index([status, runAt, priority]); @@index([storeId, type, status])
}
// Claim: UPDATE "Job" SET status='RUNNING', lockedAt=now(), lockedBy=$worker, attempts=attempts+1
//        WHERE id = (SELECT id FROM "Job" WHERE status='PENDING' AND runAt <= now() ORDER BY priority, runAt LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *;

model StorefrontEvent {               // append-only analytics stream (web-pixel standard events)
  id String @id @default(uuid(7)); storeId String; store Store @relation(fields: [storeId], references: [id], onDelete: Cascade)
  type       StorefrontEventType
  occurredAt DateTime @default(now())
  visitorId  String                                            // first-party cookie
  sessionId String?; customerId String?
  cartId String?; cart Cart? @relation(fields: [cartId], references: [id], onDelete: SetNull)
  orderId String?; order Order? @relation(fields: [orderId], references: [id], onDelete: SetNull)
  path String?; referrer String?; utmSource String?; utmMedium String?; utmCampaign String?; utmTerm String?; utmContent String?
  productId String?; variantId String?; collectionId String?; searchQuery String?; quantity Int?; value Int?; currencyCode String? @db.Char(3); countryCode String? @db.Char(2)
  deviceType String?; userAgent String?; data Json?
  @@index([storeId, occurredAt(sort: Desc)]); @@index([storeId, type, occurredAt(sort: Desc)]); @@index([storeId, visitorId, occurredAt]); @@index([storeId, productId, occurredAt]); @@index([cartId])
}
```

## Appendix B — Order state machines

### B.1 `financialStatus` (derived from `OrderTransaction` rows with `status = SUCCESS`, recomputed in the same transaction as every transaction write)

```
received   = Σ amount of SUCCESS (SALE | CAPTURE)                                  → Order.totalReceived
refunded   = Σ amount of SUCCESS REFUND                                            → Order.totalRefunded
authorized = Σ SUCCESS AUTHORIZATION − Σ its children (CAPTURE | VOID)             → Order.totalCapturable
netPayment = received − refunded
totalOutstanding = max(0, currentTotalPrice − netPayment)

if received == 0 and refunded == 0:
    authorized > 0                       → AUTHORIZED
    ∃ AUTHORIZATION voided/expired       → VOIDED
    cancelledAt != null                  → VOIDED        (cancelled unpaid order)
    else                                 → PENDING
elif refunded == 0:
    received >= totalPrice ? PAID : PARTIALLY_PAID
else:
    refunded >= received ? REFUNDED : PARTIALLY_REFUNDED
```

| From | Trigger (write) | To |
|---|---|---|
| — | Checkout completed with manual provider → `SALE` gateway=manual status=PENDING | PENDING |
| — | `payment_intent.succeeded` (automatic capture) → `SALE` stripe SUCCESS = PI amount | PAID |
| — | `payment_intent.amount_capturable_updated` (manual capture) → `AUTHORIZATION` SUCCESS | AUTHORIZED |
| — | Gift cards cover 100% → `SALE` gateway=gift_card SUCCESS, no PI | PAID |
| — | Draft order completed "payment pending" / "mark as paid" | PENDING / PAID |
| PENDING | Admin "Mark as paid" → PENDING SALE becomes SUCCESS (`processedAt=now`) | PAID |
| PENDING | Admin records partial manual payment → extra SALE manual SUCCESS | PARTIALLY_PAID |
| PENDING | Cancel order → PENDING SALE set to FAILURE, `cancelledAt` | VOIDED |
| AUTHORIZED | Admin "Capture" full → `CAPTURE` SUCCESS (parent = auth) via `paymentIntents.capture` | PAID |
| AUTHORIZED | Partial capture with `final_capture: true` | PARTIALLY_PAID |
| AUTHORIZED | Cancel / "Void" → `VOID` SUCCESS via `paymentIntents.cancel`; or Stripe `payment_intent.canceled` after 7-day auth expiry | VOIDED |
| PARTIALLY_PAID | Remaining paid (manual SALE or second PI) | PAID |
| PAID / PARTIALLY_PAID | Refund with `refunded < received` | PARTIALLY_REFUNDED |
| PAID / PARTIALLY_REFUNDED | Refund reaching `received` | REFUNDED |
| PAID | Cancel without refund | PAID (Shopify keeps it paid until a refund is created) |
| REFUNDED, VOIDED | — | terminal |

Stripe REFUND transactions carry Stripe's own status (`succeeded → SUCCESS`, `pending → PENDING`, `failed → FAILURE`); `refund.updated` finalizes PENDING ones and recomputes.

### B.2 `fulfillmentStatus` (derived from `FulfillmentOrder` rows, recomputed on every fulfillment-domain write)

```
openFOs   = FOs with status ∉ {CLOSED, CANCELLED}
remaining = Σ FulfillmentOrderLineItem.remainingQuantity over openFOs
fulfilled = Σ LineItem.fulfilledQuantity

remaining == 0 and fulfilled > 0                → FULFILLED
fulfilled > 0                                   → PARTIALLY_FULFILLED
openFOs non-empty and all ON_HOLD               → ON_HOLD
openFOs non-empty and all SCHEDULED             → SCHEDULED
else                                            → UNFULFILLED (also cancelled orders)
```

| FulfillmentOrder from | Trigger | To |
|---|---|---|
| — | Order created; one FO per (assigned location, delivery method) | OPEN |
| — | `fulfillAt` in the future (draft order "schedule") | SCHEDULED |
| — | Manual payment and store setting "hold until paid" | ON_HOLD (AWAITING_PAYMENT) |
| SCHEDULED | `fulfillAt` reached (job) or "fulfill now" | OPEN |
| OPEN / IN_PROGRESS | Fulfillment created for part of remaining | IN_PROGRESS |
| OPEN / IN_PROGRESS | Fulfillment covers all remaining | CLOSED |
| any open | Hold added (`FulfillmentHold` row) | ON_HOLD |
| ON_HOLD | Last hold released; AWAITING_PAYMENT auto-releases when order is marked paid | OPEN (or SCHEDULED) |
| any open | Refund with restockType CANCEL on unfulfilled units reduces `remainingQuantity`/`totalQuantity`; FO with nothing left and no fulfillments | CLOSED |
| any open | Order cancelled | CANCELLED |
| CLOSED | Fulfillment cancelled → quantities restored | IN_PROGRESS / OPEN |
| any open | "Change location" | same status, new `assignedLocationId`, committed stock moves location |

Fulfillments are created directly as `SUCCESS` (no fulfillment services); `displayStatus` follows `FulfillmentEvent.status` (IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, READY_FOR_PICKUP, PICKED_UP). Cancelling a fulfillment restores FO quantities and `LineItem.fulfilledQuantity` and re-commits inventory. `closedAt` is set when fulfilled and nothing outstanding, or when every line was refunded/cancelled; cancelling sets `cancelledAt` and closes.

## Appendix C — Checkout → Order conversion

Entry points, all calling the same `convertCartToOrder(cartId, evidence)`:

1. Stripe webhook `payment_intent.succeeded` (automatic capture) or `payment_intent.amount_capturable_updated` (manual capture).
2. Client return path after `stripe.confirmPayment` (redirect/3DS): the server retrieves the PI and, if `succeeded`/`requires_capture`, calls the same function so the thank-you page never waits for the webhook.
3. Manual payment provider: Server Action "Complete order", immediate.
4. Draft order "mark as paid / payment pending": creates a Cart from the draft, then 3.

Webhook idempotency:

```
handleStripeWebhook(rawBody, signature):
  event = stripe.webhooks.constructEvent(rawBody, signature, secret)
  try INSERT StripeWebhookEvent(id=event.id, type, livemode, payload, status=RECEIVED)
  except UniqueViolation:
    row = SELECT … WHERE id = event.id
    if row.status in (PROCESSED, IGNORED): return 200
    # FAILED / RECEIVED (crashed mid-way): fall through; conversion itself is idempotent
  try:
    result = dispatch(event)          # convertCartToOrder / recordCapture / recordRefund / voidAuth
    UPDATE StripeWebhookEvent SET status=PROCESSED, processedAt=now(), orderId=result.orderId, attempts+1
    return 200
  except e:
    UPDATE StripeWebhookEvent SET status=FAILED, error=e.message, attempts+1
    return 500                        # Stripe retries; a STRIPE_EVENT_REPROCESS job also retries FAILED rows
```

Cart lookup: `paymentIntent.metadata.cartId` and `Cart.stripePaymentIntentId` (unique) must agree; mismatch → event IGNORED with error.

Pricing freeze: `beginPayment` prices the cart fully (Appendices F, G, H), stores `Cart.pricingSnapshot` + `pricingHash`, creates the PI with `amount = snapshot.totalAmount − giftCardAmount`, `metadata: { storeId, cartId, pricingHash }`, `idempotencyKey = cartId + ":" + pricingHash`. Any later cart mutation invalidates the snapshot and updates the PI. At conversion the snapshot is authoritative; it is never re-priced.

Write set (one transaction, `SELECT … FOR UPDATE` on the cart first):

```
convertCartToOrder(cartId, evidence):
  BEGIN
    cart = Cart FOR UPDATE
    if cart.orderId != null: (replay) upsert Stripe ids on the existing transaction; COMMIT; return order
    snapshot = evidence.kind == "stripe" ? cart.pricingSnapshot (assert pricingHash matches; on mismatch still create from snapshot and log CRITICAL event)
                                       : priceCart(cart) + validateManualPath(snapshot)   # inventory DENY, discount limits, gift card balances → UserError before any write
    store = Store FOR UPDATE; number = store.nextOrderNumber; nextOrderNumber += 1          # gapless per store
    customer = findOrCreateCustomer(store, cart.email, cart.customerId)                     # (storeId, email) unique
    billing/shipping = INSERT MailingAddress copies
    order = INSERT Order(number, name = prefix+number+suffix, confirmationNumber, customer, email, phone, addresses,
        currencyCode, financialStatus = manual ? PENDING : automatic ? PAID : AUTHORIZED, fulfillmentStatus = UNFULFILLED,
        taxesIncluded, taxExempt, requiresShipping, all totals from snapshot (total* and current* pairs), totalOutstanding = totalPrice,
        note, customAttributes, sourceName = draft ? "draft_order" : "web", cartId, draftOrderId, landingSite, referringSite, clientIp, paymentGatewayNames)
    INSERT LineItem rows (snapshot of title/variantTitle/sku/vendor/imageUrl/quantity/currentQuantity/originalUnitPrice/originalTotal/totalDiscount/discountedTotal/taxable/requiresShipping/isGiftCard/weightGrams/customAttributes)
    INSERT DiscountApplication + DiscountAllocation rows, ShippingLine (unless nothing shippable), TaxLine rows
    payments:
      stripe  → OrderTransaction(kind = manual capture ? AUTHORIZATION : SALE, SUCCESS, amount = pi.amount, gateway "stripe", stripePaymentIntentId, stripeChargeId, stripeBalanceTransactionId, paymentDetails, authorizationExpiresAt = created + 7d if manual, test = !livemode)
      manual  → OrderTransaction(SALE, PENDING, amount = total − giftCardAmount, gateway "manual", paymentProviderId)
      gift cards → for each applied card FOR UPDATE: use = min(balance, amountUsed); balance −= use; GiftCardTransaction(DEBIT); OrderTransaction(SALE, SUCCESS, gateway "gift_card")  # shortfall stays outstanding, never fails after Stripe charged
    recomputeFinancialAggregates(order)
    fulfillment: groups = routeLines(lines, cart) (Appendix D); per group INSERT FulfillmentOrder(OPEN, or ON_HOLD/AWAITING_PAYMENT for manual when the store holds unpaid orders) + FulfillmentOrderLineItem(totalQuantity = remainingQuantity = q)
                 per tracked line moveInventory(item, location, from = reservation ? RESERVED : AVAILABLE, to = COMMITTED, q, ORDER_PLACED); mark cart reservations consumed
    discounts: INSERT DiscountUsage per application; Discount.usageCount += 1, totalSales += totalPrice; DiscountRedeemCode.usageCount += 1
    customer: numberOfOrders += 1, amountSpent += totalPrice, lastOrderId/At, marketing consent; upsert CustomerAddress if asked
    UPDATE Cart SET status = COMPLETED, completedAt, orderId, recoveryEmailState = SUPPRESSED; DraftOrder → COMPLETED if any
    INSERT Event("placed"), and "paid" | "sale_pending"
    INSERT Job rows: SEND_EMAIL(ORDER_CONFIRMATION | ORDER_PAYMENT_PENDING_INSTRUCTIONS), SEND_EMAIL(STAFF_NEW_ORDER),
                     WEBHOOK_DELIVERY(ORDERS_CREATE, ORDERS_PAID if paid, INVENTORY_LEVELS_UPDATE, CHECKOUTS_UPDATE),
                     GIFT_CARD_ISSUE if any gift-card line (deferred until paid), BEST_SELLING_RECOMPUTE (uniqueKey per store, runAt now+1h)
  COMMIT; after(): kick the job runner
```

Failure semantics: any exception rolls everything back (including the order-number bump). On the Stripe path nothing after the lock may raise a user error: under `CONTINUE` inventory goes negative; under `DENY` a race that slipped past the reservation creates the FO `ON_HOLD (INVENTORY_OUT_OF_STOCK)` plus a critical Event instead of failing.

## Appendix D — Inventory movement rules

Quantities per `InventoryLevel`: `available`, `committed`, `reserved`, `incoming`, `damaged`, `safetyStock`, `qualityControl`; `onHand = available + committed + reserved + damaged + safetyStock + qualityControl`. Every movement writes `InventoryAdjustment` ledger rows (one per quantity touched, shared `groupId`, with `quantityAfterChange`) through a single `moveInventory()` code path. Untracked items never move.

| Moment | Movement (per line, quantity q, at the FO's location) | Ledger reason |
|---|---|---|
| Stripe `beginPayment` (PI created) | `available −q`, `reserved +q`; `InventoryReservation(cartId, expiresAt = now + 30 min)` | RESERVATION_CREATED |
| Reservation expires / PI fails / cart abandoned | `reserved −q`, `available +q` | RESERVATION_DELETED |
| Order created (Stripe path) | `reserved −q`, `committed +q` | ORDER_PLACED |
| Order created (manual path) | `available −q`, `committed +q` | ORDER_PLACED |
| Draft order with `reserveInventoryUntil` | `available −q`, `reserved +q` | RESERVATION_CREATED |
| Fulfillment created | `committed −q` (onHand drops) | ORDER_FULFILLED |
| Fulfillment cancelled | `committed +q` | FULFILLMENT_CANCELLED |
| Order cancelled, restock | `committed −q`, `available +q` | ORDER_CANCELLED |
| Order cancelled, no restock | `committed −q` | ORDER_LINE_REMOVED |
| Refund line CANCEL (unfulfilled) | `committed −q`, `available +q` | REFUND_RESTOCK |
| Refund line RETURN (fulfilled) | `available +q` at chosen location | REFUND_RESTOCK |
| Refund line NO_RESTOCK, unfulfilled | `committed −q` | ORDER_LINE_REMOVED |
| Admin adjustment | `available ±n` (or damaged/safetyStock/qualityControl/incoming) | merchant-chosen reason |

Oversell policy (`ProductVariant.inventoryPolicy`): `sellable = tracked ? Σ available over active locations that fulfil online orders : ∞`. DENY rejects add-to-cart/checkout/beginPayment when `requested > sellable`; CONTINUE always allows (available may go negative). The manual conversion path re-checks under the Store lock; the Stripe path never fails (Appendix C).

Location routing: candidates = active locations with `fulfillsOnlineOrders`, ordered by `fulfillmentPriority`; pickup orders route to the pickup location. Prefer one location that covers every shippable line; otherwise split per line into the first location with stock; a line no location can cover goes to the highest-priority location (allowed under CONTINUE or on the Stripe path, where it creates the out-of-stock hold). Non-shippable lines form an FO with `deliveryMethodType = NONE` at the default location. `VARIANTS_OUT_OF_STOCK` / `VARIANTS_IN_STOCK` webhooks fire when `sellable` crosses 0.

## Appendix E — Refund flow

Input mirrors Shopify's `refundCreate`: `refundLineItems[{lineItemId, quantity, restockType, locationId?}]`, `shipping{fullRefund | amount}`, `transactions[{parentTransactionId, amount}]`, `note`, `notify`, optional `overrideTotal`.

```
suggestedRefund(order, input):
  for each rl: li = line item; Q = li.quantity; already = li.refundedQuantity; q = rl.quantity (≤ li.currentQuantity)
    share(total) = round(total*(already+q)/Q) − round(total*already/Q)         # cumulative proration, no drift across partial refunds
    lineSubtotal = share(li.discountedTotal)                                    # after PRODUCT-class discounts
    orderLevel   = Σ over ORDER-class DiscountAllocation a on li: part = round(a.allocatedAmount*(already+q)/Q) − a.refundedAmount; a.refundedAmount += part
    rl.subtotal  = lineSubtotal − orderLevel;  rl.price = rl.subtotal / q;  rl.totalTax = Σ li.taxLines t: share(t.price)
  shippingRefund = fullRefund ? (sl.currentDiscountedPrice, prorated shipping tax) : (amount, amount × sl rate)
  subtotal = Σ rl.subtotal + shippingRefund.subtotal; tax = Σ rl.totalTax + shippingRefund.tax
  maxRefundable = order.totalReceived − order.totalRefunded
  return { lineItems, shipping, subtotal, tax, total = min(subtotal + tax, maxRefundable), maxRefundable }

createRefund(order, input):
  BEGIN; lock Order; s = suggestedRefund(order, input); amount = input.overrideTotal ?? s.total (0 < amount ≤ s.maxRefundable)
  INSERT Refund, RefundLineItem rows (restocked = restockType != NO_RESTOCK), RefundShippingLine (and ShippingLine.currentDiscountedPrice −= subtotal)
  if amount != s.total: INSERT OrderAdjustment(REFUND_DISCREPANCY, amount − s.total, reason)
  for each t in input.transactions (Σ == amount), parent = OrderTransaction(t.parentTransactionId):
    stripe    → r = stripe.refunds.create({ payment_intent, amount, metadata }, { idempotencyKey: refund.id + ":" + parent.id }); OrderTransaction(REFUND, map(r.status), gateway "stripe", parentTransactionId, refundId, stripeRefundId)
    gift_card → GiftCard.balance += amount; GiftCardTransaction(CREDIT); OrderTransaction(REFUND, SUCCESS, gateway "gift_card")
    manual    → OrderTransaction(REFUND, SUCCESS, gateway "manual")
  Refund.totalRefunded = Σ SUCCESS refund transactions; processedAt
  per rl: LineItem.currentQuantity −= q, refundedQuantity += q; FO/inventory per Appendix D by restockType
  recompute Order.current* (subtotal, tax, shipping, discounts, total), financial aggregates, fulfillment status, maybe closedAt
  Customer.amountSpent −= amount; Event("refunded"); Job SEND_EMAIL(ORDER_REFUND) if notify; Jobs WEBHOOK_DELIVERY(REFUNDS_CREATE, ORDERS_UPDATED, INVENTORY_LEVELS_UPDATE)
  COMMIT
```

`refund.failed` sets that REFUND transaction to FAILURE, recomputes aggregates and writes a critical Event; restock/line-quantity changes are not reverted automatically (money and stock are independent, as in Shopify). Cancel order = optional refund of all `currentQuantity` with restock, or void the authorization / fail the pending manual sale; sets `cancelledAt`, `cancelReason`, FOs → CANCELLED, inventory per Appendix D, Event, ORDER_CANCELLED email, ORDERS_CANCELLED webhook.

## Appendix F — Discount evaluation

Sources: active `Discount.method = AUTOMATIC` rows plus the cart's entered codes (`CartDiscountCode`, in entry order). Draft-order manual discounts are separate `ManualDiscountApplication` rows.

Combination (Shopify `combinesWith`): A and B coexist iff `A.combinesWith[class(B)] && B.combinesWith[class(A)]`. Entered codes win over automatic discounts; a new code that conflicts with an applied one is kept with `applicable = false` (NOT_COMBINABLE). Application order: PRODUCT → ORDER → SHIPPING; order discounts act on the subtotal already reduced by product discounts; same-class discounts compound. Discounts apply before tax. Gift-card lines never receive product/order discounts.

```
evaluateDiscounts(cart, ctx = { store, customer, email, now, shippingAddress, selectedShipping }):
  lines = [{ lineId, variant, product, collectionIds, qty, unitPrice, originalTotal, discountedTotal = originalTotal, isGiftCard, taxable, requiresShipping }]
  candidates = entered codes (resolved via DiscountRedeemCode.codeNormalized = upper(trim(code)); unknown → applicable=false NOT_FOUND)
             + automatic discounts with startsAt <= now < (endsAt ?? ∞)

  # 1. eligibility (reject reasons: EXPIRED_OR_SCHEDULED, CUSTOMER_NOT_ELIGIBLE, USAGE_LIMIT_REACHED, CUSTOMER_REQUIRED, ALREADY_USED, MIN_SUBTOTAL, MIN_QUANTITY, BXGY_PREREQ, DESTINATION, NO_ENTITLED_ITEMS)
  for c in candidates: d = c.discount
    date window; customerSelectionType CUSTOMERS → customer ∈ d.customers; usageLimit vs usageCount
    appliesOncePerCustomer → needs customer or email, and no DiscountUsage for (discountId, customerId | email)
    scope = entitledLines(d, lines)    # customerGetsItemsType ALL → all non-gift-card lines; PRODUCTS/COLLECTIONS → matching variant/product/collection
    reqLines = d.type == BXGY ? prerequisiteLines(d, lines) : scope
    minimumRequirementType SUBTOTAL → Σ reqLines.discountedTotal >= minimumSubtotal; QUANTITY → Σ reqLines.qty >= minimumQuantity
    BXGY: customerBuysValueType QUANTITY → Σ buys.qty >= customerBuysQuantity; PURCHASE_AMOUNT → Σ buys.discountedTotal >= customerBuysAmount
    FREE_SHIPPING: destinationSelectionType COUNTRIES → shippingAddress.countryCode ∈ destinationCountryCodes or includeRestOfWorld
    scope empty and type != FREE_SHIPPING → NO_ENTITLED_ITEMS

  # 2. combination set: codes first (entry order), then automatic by estimated value desc; keep c iff combinable with every accepted
  # 3. PRODUCT class (compounds on discountedTotal); allocationMethod = fixed amount not per item ? ACROSS : EACH
    BASIC PERCENTAGE      → per entitled line amt = round(discountedTotal × percentageBps / 10000)
    BASIC FIXED per item  → amt = min(discountedTotal, amount × qty)
    BASIC FIXED across    → splitAcross(entitled lines, min(amount, Σ discountedTotal))
    BXGY                  → sets = min(floor(prerequisites / customerBuysQuantity), usesPerOrderLimit); reward the cheapest entitled units (sets × customerGetsQuantity); amt per line = percentage or min(perUnit × n, amount × n)
  # 4. ORDER class on the reduced subtotal: total = percentage of subtotal or min(amount, subtotal); splitAcross(all non-gift-card lines) — recorded per line but does not change discountedTotal
  # 5. SHIPPING class after a shipping option is chosen: skip if selectedShipping.price > maximumShippingPrice; allocate the full shipping price

  return { lines (discountedTotal, totalDiscount = Σ PRODUCT allocations), applications (index = order), allocations,
           subtotal = Σ discountedTotal − Σ ORDER allocations, cartDiscountAmount, totalDiscounts, shippingDiscount, rejected }

allocate(app, line, amt): amt = min(amt, line.discountedTotal); PRODUCT class also reduces line.discountedTotal; record allocation; app.totalAllocated += amt
splitAcross(app, lines, total): largest-remainder split proportional to discountedTotal so Σ parts == total exactly
```

Storage at conversion: `DiscountApplication` (one per accepted discount, `index`) and `DiscountAllocation` (per application × line, `allocatedAmount`, `refundedAmount`). `LineItem.totalDiscount`/`discountedTotal` carry only the PRODUCT-class part (Shopify semantics); ORDER-class parts are recoverable per line for refund proration.

## Appendix G — Shipping rate resolution

Hierarchy: `DeliveryProfile` (per variant, default profile otherwise) → `DeliveryLocationGroup` (locations sharing rates) → `DeliveryZone` (countries/provinces, rest of world) → `DeliveryMethodDefinition` (flat price + optional TOTAL_PRICE / TOTAL_WEIGHT conditions). Local pickup is per `Location`.

```
resolveDeliveryOptions(cart, pricing):
  dest = cart.shippingAddress (else needsAddress)
  shippable = lines whose inventoryItem.requiresShipping; none → [{ handle "none", NONE, price 0 }]
  for (locationId, lines) in routeLines(shippable):                       # Appendix D routing
    for each profile among those lines:
      group = DeliveryLocationGroup of profile containing locationId (none → empty rate set)
      zone  = matchZone(group.zones, dest) (none → empty rate set)
      subtotal = Σ lines.discountedTotal after product+order discounts, before tax; weight = Σ qty × weightGrams
      rates = zone.methodDefinitions where active and all conditions hold (TOTAL_PRICE/TOTAL_WEIGHT with GREATER_THAN_OR_EQUAL_TO / LESS_THAN_OR_EQUAL_TO)
  any empty rate set → unshippable ("This order can't be shipped to your address")
  combine rate sets: same-name rates merge by summing prices, otherwise Cartesian product with titles joined by " + "; handle = ids joined by "+"
  local pickup: each active location with localPickupEnabled that can supply every shippable line → { handle "pickup:<id>", PICK_UP, price 0, pickupTime, instructions, address }
  sort by price, then title; SHIPPING-class discounts apply to the selected option afterwards

matchZone(zones, dest): exact country+province > country without provinces > restOfWorld
```

The selection is stored on the cart (`selectedDeliveryHandle`, `selectedDeliveryPrice`, `pickupLocationId`), re-validated at `beginPayment`, and becomes the order's `ShippingLine` and the FO `deliveryMethodType`.

## Appendix H — Tax computation

Inputs: `Store.taxesIncluded`, `Store.taxShipping`, `TaxRate` (country, optional province, `ratePpm`, title), `TaxOverride` (collection or shipping, country/province), `Customer.taxExempt`, `ProductVariant.taxable`, gift-card lines (never taxed).

```
taxAddress = pickup ? pickupLocation.address : (shippingAddress ?? billingAddress ?? store.address)
ratesFor(country, province, line) = TaxOverride for a collection of the line at (country, province) ?? TaxRate rows for (country, province) ?? rows for (country, null)   # several rows = several TaxLines, non-compounded
computeTax(pricing, cart):
  taxExempt → no tax
  per taxable non-gift-card line: base = discountedTotal − ORDER-class allocations on the line
     inclusive: tax = round(base × r / (1_000_000 + r));  exclusive: tax = round(base × r / 1_000_000)   (r = ratePpm)
  shipping (if store.taxShipping): same on shippingLine.discountedPrice with the shipping override or the destination rates
  totalTax = Σ taxLines; totalPrice = taxesIncluded ? subtotal + shipping : subtotal + shipping + totalTax
```

Per line: exclusive `tax = round(P × r)`, `charged = P + tax`; inclusive `tax = round(P × r / (1 + r))`, `charged = P` (shown as "Includes … tax"). Rounding half-up per tax line in minor units; `Order.taxLines` aggregates by (title, rate). Refund tax is prorated from stored `TaxLine.price`, never recomputed, so later rate edits do not alter history.

## Appendix I — Left out on purpose, risks, unverified points

Left out (each is additive later): multi-currency presentment / price lists (the hardest retrofit: it doubles every money column; `presentmentCurrencyCode` + `presentmentExchangeRate` on Order keep display conversion possible — *display* presentment per market was built in Phase 5, see Appendix O; price lists and charging in another currency are what is still out. The column is a `Decimal(18,6)`, not the `presentmentExchangeRateMicros Int` this line and the A.6 draft first named), ~~order editing (the original/current column pairs already follow Shopify's shape)~~ — built in Phase 5, see Appendix Q, ~~returns objects (refund `RETURN` restock covers stock and money)~~ — built in Phase 5, see Appendix P, fulfillment services and carrier-calculated rates, publications/sales channels, translations (which is why Settings lost its **Languages** row in Phase 7, see Appendix V — the row led to a placeholder and was deleted rather than reworded, because a reworded row still goes nowhere), saved searches, Shopify Functions, apps, risk analysis, ~~payouts/disputes~~ — disputes are recorded from Phase 6, see Appendix U; payouts and Radar stay out on purpose, because `getStripe()` builds one client from a single platform-wide `STRIPE_SECRET_KEY` (no Stripe Connect), so a per-store Payouts page would show every store the same numbers — POS, B2B, selling plans, duties, tipping, bundles, unit prices, compounded taxes, local-delivery radius.

Risks to manage from day one:
- Polymorphic `Metafield.ownerType/ownerId` and `Event.subjectType/subjectId` have no FK; ~~orphan cleanup is a job~~ — settled in Phase 6 (Appendix U) the other way round: deleting an owner removes its metafields **in the same transaction**, which is the contract `prisma/schema.prisma` already stated, and `JobType.METAFIELD_CLEANUP` stays a reserved enum value with no producer and no handler. `Event` is deliberately not swept at all: it is the merchant-visible timeline, and it outlives its subject on purpose.
- Denormalized aggregates (`Order.total*`, `Customer.numberOfOrders/amountSpent`, `Discount.usageCount`, `Collection.productsCount`, `LineItem.fulfilledQuantity`) are written in the same transaction as their sources; a `reconcile` job recomputes from source.
- Partial unique indexes and CHECK constraints live in hand-written migration SQL (Prisma's schema language cannot express them).
- Global uniques on purpose: `Domain.host`, `StripeWebhookEvent.id`, `Job.uniqueKey`.
- `Cart` doubles as checkout: `orderId` and `stripePaymentIntentId` stay unique; `MERGED` status exists for cart merging.
- `InventoryLevel` stores quantity columns; every write goes through `moveInventory()` which also writes the ledger.
- Order numbers serialize on the Store row lock (fine at personal scale, gapless).
- ~~`StorefrontEvent` grows unbounded~~ — capped at 400 days by the Phase 6 retention sweep (Appendix U); partition by month before tens of millions of rows inside that window.
- Weights stored in grams plus the merchant's display unit.
- `ProductVariant.optionValuesKey` is recomputed only inside the variant service.

Not verified against shopify.dev (Shopify help-center knowledge or our own rule): discount sequencing PRODUCT → ORDER → SHIPPING and code-over-automatic precedence; "minimum requirement applies to entitled items only"; inventory timing (available → committed on placement, on-hand drop on fulfillment); abandoned-checkout email delays (default 10 h); `OrderAdjustment` discrepancy reason values (modelled as text); exact `CollectionSortOrder` enum spellings; nested `DiscountCustomerGets` / `DiscountMinimumRequirement` union field names; `UnitSystem` and customer-accounts setting values. Everything else in Appendix A (Product, ProductVariant, ProductOption/Value, Media, Collection rules, InventoryItem/Level, Location, Order, LineItem, Fulfillment/FulfillmentOrder/Hold/Event, Refund objects, OrderTransaction kinds/statuses, DraftOrder, Customer, MailingAddress, discount code/automatic types, GiftCard, Metafield/Metaobject, Delivery profile/zone/method/condition/local pickup, TaxLine, Market, Menu/MenuItem, Page, Blog/Article, UrlRedirect, ShopPolicy, WebhookSubscription topics, staff permissions, Shop, Domain, OnlineStoreTheme, AbandonedCheckout, Storefront Cart, DeliveryMethodType, DiscountApplication enums, inventory adjustment reasons) was checked against the fetched pages.

## Appendix J — Phase 2 as built: deliberate deviations and deferred items

Recorded after the Phase 2 engine audit (2026-09-14) so later phases know what is intentionally different or still missing.

**Deviations from the text above (intentional)**
- A discount code the cart doesn't qualify for (including NOT_COMBINABLE) is refused with a message and not saved on the cart. Appendix F keeps it with `applicable = false`; buyers found the stuck, inapplicable code confusing. A CUSTOMER_REQUIRED code is still kept.
- Refunds always split across the order's payments automatically (gift cards first, then newest capture); the admin cannot pick the parent transaction (`transactions[]` input of refundCreate is not supported).
- Refunded shipping tax is prorated from the stored shipping TaxLine, never recomputed from the rate, so a refund can't return more tax than was charged.
- Unshipped units refunded with "restock" go back to the fulfillment order's own location (they were committed there); the requested location only applies to returned (shipped) units.
- Refund proration spreads a line's discounted total evenly per unit, so refunding the paid unit of a buy-one-get-one line returns half the line's price.
- Cancelling a paid order refunds first; the emptied fulfillment orders then read CLOSED rather than CANCELLED (the order's fulfillment status is the same either way).
- Customer.amountSpent follows money kept plus money still owed per order (it drops when items are removed, refunded or the order is cancelled).
- Percentage product discounts are recorded with allocation method EACH (Shopify's API reports "across" for them; only relevant for exports).

**Card payment rules adopted after the Phase 2 review (these refine Appendix C)**
- A PaymentIntent is never re-priced in place. Any change to the cart or the checkout (contact, address, delivery, codes) cancels the open intent and releases its stock hold; paying requests a fresh intent for exactly the price on screen (the view exposes a `paymentKey` that changes with it). An intent is reused only when its amount and pricing hash still match.
- The open intent is cancelled before the new price is frozen, and freezes are serialized with the cart row lock, so an intent can never be paid at a stale amount.
- "Complete order" with a manual method first settles a card intent: one that already succeeded becomes the order, one still processing blocks the manual order, an open one is cancelled.
- Money Stripe took is never dropped: a successful intent the cart has since replaced still becomes the order (flagged), and a successful intent for a checkout that is already an order is recorded on that order with a critical "duplicate payment" alert.
- A declined card keeps the stock hold (the same intent can be retried with another card); holds end on expiry, a checkout change, cancellation or order placement. Only the cart's current intent can release the cart's hold.
- Capturing an authorization never takes more than the order still owes (items may have been taken off); the remainder is released.
- An admin card refund whose Stripe call got no answer stays PENDING (never FAILED) until the refund.* webhook reports it; only a definite Stripe rejection marks it failed. Refunds carry an idempotency key from the form, so a repeated submission re-sends the same call instead of refunding twice.

**Known gaps (tracked, not yet built)**
- ~~A DENY line that only several locations can cover together is reported out of stock: routing places a whole line at one location (`it.fails` KNOWN GAP test in tests/unit/commerce/pricing.test.ts). Fix together with reservations by splitting a line's quantity across locations.~~ — built in Phase 6, see Appendix U: routing splits a line across locations, that test is an ordinary passing one, and the suite has no expected failures left.
- ~~Rest-of-world free shipping (`includeRestOfWorld`) needs a Discount column, the mapping in checkout/context.ts and the rest-of-world zone match exposed by shipping/pricing.~~ — built in Phase 6, see Appendix U; the A.11 column at the top of this file and the rule in Appendix F are both implemented as written.
- Customer-specific discounts need the checkout to know the customer (customer accounts, Phase 3); a guest whose email belongs to an eligible customer gets "Log in to use this code".
- Outbound webhooks: built in Phase 5 for orders, refunds, fulfillments, products, collections, customers and inventory levels (Appendix M). Checkout and cart topics are in the enum but still not emitted.
- Also later: ~~manual fulfillment holds and release~~ — built in Phase 6, see Appendix U — scheduled fulfillment (fulfillAt + "fulfill now", still unreachable: `fulfillAt` has no producer and its two banners are deliberately dead code, Appendix W), ~~moving a fulfillment order to another location~~ — built in Phase 7 wave B, see Appendix W: a shipment that has shipped nothing and holds nothing moves to another active location and its committed units move with it, under the order and stock locks, in one ledger group — ~~recording a partial manual payment~~ — built in Phase 7 wave A, see Appendix V: `markAsPaid` takes an optional amount, a part payment lands the order on PARTIALLY_PAID, and only the payment that clears the balance releases the `AWAITING_PAYMENT` hold — ~~draft-order `reserveInventoryUntil`~~ — built in Phase 7 wave B, see Appendix W: a "Reserve stock until" date on the draft editor writes it, the hold lapses through the existing sweep and `placeOrder` consumes it — VARIANTS_IN/OUT_OF_STOCK events, ~~BEST_SELLING_RECOMPUTE~~ — best-selling is a real sort from Phase 6, computed inside a cached read that each sale invalidates, so the enum value stays reserved with no handler **by design** (as does METAFIELD_CLEANUP) — ~~a STRIPE_EVENT_REPROCESS job for FAILED webhook rows (Stripe retries them for 3 days today)~~ — built in Phase 6: the value now has a producer (the `stripeEvents` maintenance pass) and a handler — and a reconcile job for incremented counters, which Phase 6 looked at and deferred with a reason (Appendix U).
- Live Stripe verification (test card 4242, refunds visible in the Stripe dashboard) needs Stripe test keys in .env.local; the card path is covered by integration tests with a simulated Stripe client and real webhook signatures.

## Appendix K — Phase 3 as built: gift cards

- Codes are 16 characters from an alphabet without look-alikes. The database keeps the sha256 of the normalized code (lookups), the last four characters (admin display) and an AES-256-GCM copy keyed from `GIFT_CARD_SECRET` (falls back to `BETTER_AUTH_SECRET`) so a card can be re-sent to its recipient; the admin never shows the full code after issuing. Rotating the secret makes stored codes unreadable (the cards still work, they just can't be re-sent).
- Checkout has one "Discount code or gift card" field: a discount code wins when one matches, otherwise a gift card of the store is looked up. Up to 5 cards per checkout, used in the order they were applied.
- Gift cards pay after discounts, shipping and taxes: they lower the amount due, not the order total. The card PaymentIntent is for total − gift cards; when cards cover everything the buyer completes with "Paid by gift card" (no PaymentIntent). The snapshot (and so `paymentKey`) includes each card's share, so a balance that changed after the page priced it refuses "Complete order" with "Your order changed".
- Gift cards are debited only when the order is placed (inside the placing transaction, each card under a row lock; one SALE `gift_card` transaction per card). Manual/free path: a card that can no longer cover its share stops the order before anything is charged. Card path: the card payment already went through, so the order is kept, the shortfall stays owed (partially paid) and a critical timeline alert explains it. ~~Known gap: Shopify charges gift cards before the card; here a card emptied by a concurrent checkout during the few seconds of a card payment leaves an outstanding balance for the merchant to collect.~~ — closed in Phase 6, see Appendix U: a gift card applied to a card checkout is **held** (debited) when the PaymentIntent is created, on the same 30-minute clock as the stock reservation, and the order stamps that same DEBIT rather than debiting again. The manual, free, draft-order and admin paths take no hold and still spend the card at placement exactly as described here.
- Gift cards can't buy gift cards: gift card lines are excluded from what cards may pay (and from discounts and taxes, as before).
- Refunds go back onto the gift card first (refund engine order), crediting the card in the same transaction with a CREDIT ledger row linked to the refund.
- Buying a gift card product: each order line has `isGiftCard`; once the order is fully paid, `recomputeOrder` enqueues GIFT_CARD_ISSUE (unique per order). The job issues one card per remaining unit that has no card yet (order row lock, idempotent), links it to the order, line item and customer, emails it (GIFT_CARD_CREATED) and fulfills the gift card lines. Recipient delivery (send to someone else on a date) is not built yet.
- The job runner no longer marks a job finished when it was re-armed by `enqueue()` while running (it stays PENDING and runs again).

**Customer accounts and staff (Phase 3 as built)**
- Customers log in on the store's own host with an emailed 6-digit code (Better Auth email OTP). The code endpoints refuse the platform host; the session cookie is host-only, so a login never reaches another store or the admin. A session only counts for the store whose host it arrived on, and only while the customer's email still equals the session user's verified email (staff changing the email disconnects the account).
- Settings › Customer accounts (also in Settings › Checkout): Don't use accounts (no Account links on the store, no login at checkout), optional, or required (checkout sends guests to the code login and back). Checkout follows the login: the cart gets the customer (their email is then fixed, their default address fills an empty shipping address, customer-only discount codes apply) and loses it again on logout. ~~Known gap: "required" is enforced by the checkout page; the checkout service itself does not re-check it yet.~~ — closed in Phase 6, see Appendix U: `assertReadyToPay` refuses a cart with no linked customer on a REQUIRED store, and the storefront logout now unlinks the cart, which is what makes the guard hold against a surviving cart cookie.
- Staff: invitations, built-in roles (owner, admin, staff, limited) and custom roles (Better Auth dynamic access control) with rules on top (at least one owner; only owners grant owner; nobody grants more than they hold). Better Auth's /organization/* endpoints are refused over HTTP: store and staff changes only go through the app's server actions, which enforce those rules.
- Platform: password reset by email link (/forgot-password → /reset-password); ?next redirects only accept same-site paths. People who first became customers through a code login have no password: they set one through the reset link.
- E2E layout: specs named settings-*.spec.ts run after the buying suites (project chrome-settings); exclusive-*.spec.ts run last and alone (project chrome-exclusive), for settings that would stop other suites while on.

**Analytics, notifications and custom data (Phase 3 as built)**
- Metric definitions live in one place (src/lib/analytics/metrics.ts) and the SQL only sums their raw inputs, so the dashboard, the reports, the home page and the tests can't drift apart. Orders count on their order date and refunds on their refund date; test orders never count; cancelled and unpaid orders do (a sale is taken back by a refund, not by a cancellation). Total sales = net sales + shipping + the taxes added on top of prices, so a tax-inclusive store isn't charged twice. tests/integration/analytics.test.ts compares every figure with the same metric computed independently from the order rows — the Phase 3 "done when".
- Sessions come from a first-party beacon: the page posts to the store's own /api/events, and the route derives the visitor, the session (30 minutes), the device and the country (only from a trusted edge header) itself. No IP is stored and bots are dropped. Cart and checkout events are written server-side so a page can't fake them. A session converts when it completes checkout or when one of its carts became a real order.
- Notifications: a store can rename the subject (with a small {{placeholder}} syntax, validated on save), add a message of its own above the built-in content, and turn off the ones that aren't critical. Every send writes a NotificationDelivery row (queued → sent/failed, or suppressed with the reason) and emails about an order also land on its timeline. Previews render the real template with sample data in a sandboxed iframe.
- Custom data: one type registry (src/lib/metafields/types.ts) validates metafield values, metaobject fields and the admin editors, so a value refused in the API is refused in the UI with the same message. A definition's type is fixed once values exist; deleting a definition deletes its values (the confirmation says how many); references are always checked against the same store. Metaobjects reuse all of it, and deleting an entry clears the metafield values pointing at it.

## Appendix L — Phase 4 as built: online store, theme editor, domains

**Content (pages, blogs, posts, redirects)**
- Handles are unique per store, and per blog for posts, so two blogs can each have a `/hello`. An empty handle is derived from the title; a clash gets `-2`, `-3`, … (the scheme products already used).
- A post keeps the day it was first published when it is edited again, and takes today's date the first time it is made visible. Hidden pages and posts are not served, and are not in the sitemap.
- Bodies are merchant-written HTML, sanitized on the way in (the same `sanitizeRichText` product descriptions use).
- Blog posts render through two new theme sections, `main-blog` and `main-article`, so their layout is the merchant's to change. `main-blog` paginates and filters by tag.
- URL redirects catch anything no route handles: every storefront 404 asks for a redirect first (`redirectOrNotFound`). A target is a path on the store or a full `https://` address, and neither may contain whitespace. Comments on posts are in the schema but no UI writes them yet.

**Theme editor**
- The editor works on a draft. `Theme.draftSettings`, `ThemeTemplate.draftJson` and `ThemeSectionGroup.draftJson` hold it; Publish copies each draft over its live column and clears it, in one transaction, then expires the theme tag. Discard drops the draft. So nothing a merchant does in the editor reaches the storefront until they publish — the Phase 4 "done when", proved by tests/e2e/theme-editor.spec.ts.
- Edits are saved to the draft a moment after they are made (a short debounce), and the preview frame is redrawn from what the server stored. The frame is a route of its own on the admin host (`/theme-preview/{handle}/{themeId}`), so the merchant's session guards an unpublished draft; it renders the storefront's own sections and theme variables, and picks the store's newest product, collection, page, blog or post when a template needs one to draw.
- Clicking a section in the frame selects it in the tree, and selecting one scrolls the frame to it (`postMessage`, same origin). Links inside the frame are inert: it is a picture of one template, not a storefront to browse.
- Everything the editor sends is sanitized against the section schemas before it is stored: unknown section and block types are dropped, as are sections a template may not have, settings are coerced to their type, and the order lists are deduplicated and capped (30 sections, 50 blocks).
- The section catalogue reaches the browser as `SECTION_SCHEMAS` (schemas only, passed as props) — the components themselves stay on the server.

**Preferences and the password page**
- Preferences sets the home page's title and description (used by any page without its own), the social sharing image, and the password page.
- The gate lives in `resolveStorefront`, which every storefront page and every `generateMetadata` already starts with: one check turns the whole storefront away before a page's own queries run. The store's root layout passes `allowLocked` (it draws no content of its own, and the password page lives under it). This matters — gating only the layout still leaves the page's content in the RSC payload.
- The password is salted and hashed (scrypt). Getting it right sets a cookie whose value is derived from the stored hash, so changing the password ends every visitor's access. The page is a `PASSWORD` theme template with a `main-password` section, editable like the rest.

**Domains**
- A domain is connected, then verified: the merchant adds a `_shopcraft-challenge.{host}` TXT record carrying that domain's token, plus a CNAME (subdomain) or A record (apex). Verification checks the TXT record over DNS; where `VERCEL_PROJECT_ID` and `VERCEL_API_TOKEN` are set the domain is also added to the Vercel project and Vercel's own check has to pass. Without those the app still works — only the DNS records are checked, which is all a merchant can act on.
- The first domain to verify becomes the store's primary one. Every other address — the other connected domains and `{handle}.{root}` — redirects there, unless that domain's "redirect to primary" is off. The redirect happens in `resolveStorefront` too, before any query, using the original path the proxy passes along in `x-storefront-path`.
- A domain belongs to one store: connecting one another store has is refused. Removing a domain removes it from the Vercel project as well.
- The "done when" half that needs a domain you own is a deployment step (Phase 5); locally the admin flow, the DNS instructions, a failed check, and a store answering on a custom domain (and its subdomain redirecting) are covered by tests/e2e/domains-admin.spec.ts.

**E2E**
- Two workers, not three: a third pushed server actions and their refreshes past the timeouts on a dev server that compiles routes on demand.
- Specs that change what a whole store serves (the password page, a primary domain) create a store of their own instead of touching the shared demo store.

## Phase 5 — groundwork and build rules (2026-09-16)

Five areas were designed against the code as it stood after Phase 4 and reconciled together before any of them was built. What they share landed first, in one commit:

- One schema pass added every Phase 5 enum and model (WebhookSubscription/WebhookDelivery, AccessToken/ApiRateWindow, Market/MarketRegion, Return/ReturnLineItem, OrderEdit), the back-relations on Store/User/Order/LineItem/Refund/Cart, and the columns the areas share (`Order.marketId`, `presentmentCurrencyCode`, `presentmentExchangeRate`, `marketPriceAdjustmentBps`; `Cart.marketId`; `Refund.returnId`; `LineItem.orderEditId`). Exchange rates are `Decimal(18,6)`, not micros in an `Int`: USD→VND overflows int4. Enum *values* (`NotificationKind.ORDER_EDITED`) sit in their own migration, because Postgres refuses to use a value inside the transaction that added it. Every existing store was given its primary (catch-all) market by the migration; new stores get theirs from the store seed once markets land.
- `lockOrder` and `TX_OPTIONS` moved to `src/server/modules/orders/core.ts` (which still imports nothing but Prisma, zod and lib), so returns and order edits share one lock. `done()` stays in operations.ts: pulling the job kick into core.ts would make a cycle through jobs → notifications → core.
- `setInventoryAvailable()` in `src/server/modules/inventory/index.ts` is the one way to set "available" from outside a transaction (the admin action delegates to it; the Admin API and return receipts build on it).
- The queue drains every ten minutes (vercel.json) and the Stripe webhook route and the inventory action kick it after their writes. Rule: anything that enqueues inside a request kicks after commit. On a Vercel Hobby plan crons run at most daily; the kicks then carry the interactive cases and retries wait for the daily drain.
- Navigation and activity-log paths for the new screens are in place (`/settings/webhooks`, `/settings/apps`, `/orders/returns`; `subjectPath` maps STORE actions by prefix), so no area edits those two files.
- Appendix letters are reserved in build order: M webhooks, N Admin and Storefront API, O markets, P returns, Q order editing. Each area appends its own appendix at the end of this file and strikes only the known-gap line it owns (Appendix I's "returns objects"/"order editing" lines, Appendix J's webhook line).
- Build order: webhooks and the API in parallel (file-disjoint after this groundwork), then markets and returns in parallel, then order editing alone on top of all four. Non-human writers (API tokens, jobs) attribute their Event rows with `attributeToApp` + `appTitle`; nothing is added to `src/server/permissions.ts`.
- Test rules: a Playwright spec that changes store-wide behaviour (a market's prices, a primary domain, the password page) creates a store of its own; order specs assert stock as a delta (`restocked(before, after)` in tests/e2e/orders-refund.spec.ts); integration tests keep using `createTestStore()`, which runs no store seed, so every new lookup needs a zero-rows fallback; anything that must run over HTTP (the "use cache" helpers throw under Vitest) is an E2E concern.

## Appendix N — Phase 5 as built: Admin and Storefront API

Two HTTP APIs over the services Phases 1–4 already have, and per-store tokens to reach them.
`/api/admin/2026-09/…` and `/api/storefront/2026-09/…`; the version is a validated segment, and
anything else is `404 unknown_api_version`.

**Tokens**
- `shca_` + 40 base62 characters (Admin) or `shcs_` + 40 (Storefront), drawn with rejection sampling so no character is likelier than another. The database keeps `sha256(token)` and nothing else, so the plaintext exists once — in the answer to `issueToken()` — and the screen afterwards shows `shca_…f3a1`. That includes Storefront tokens: Shopify shows those forever; one code path and one leak story is worth the cost, which is that a merchant who loses one rotates and redeploys their client.
- Scopes are `"<resource>:<action>"` from the very statements staff permissions use, so `can(matrixFromScopes(scopes), "products", "write")` answers a token exactly as it answers a person. Only the three resources with endpoints are grantable (products, orders, customers) — the vocabulary can spell `settings:write`, but nothing is behind it. `orders:refund` is not grantable either: there is no refund endpoint.
- Nobody mints a token stronger than themselves: `createTokenAction` reads `getMemberPermissions(handle)` after `requireStore(handle, { settings: ["write"] })` and `issueToken` refuses through `missingPermissions()`, the rule Settings › Roles already applies to custom roles. Rotation checks it again, so a demoted member cannot re-issue a wide token.
- `rotateToken` revokes and re-issues inside one `db.$transaction`: the partial unique index on live names (`(storeId, kind, lower(name)) WHERE revokedAt IS NULL`) would refuse the new row while the old one is live. Revoking frees the name.
- Create, rotate and revoke each write a STORE `Event` whose action starts with `token`, which is what points the activity log at `/settings/apps`. Token *use* is not evented; only `lastUsedAt` moves, at most once a minute per token, decided from the row auth has already read rather than by writing on every request.

**Where the store comes from**
- `storeId` comes from the token row and from nowhere else. No cookie, no session, and never the `Host` header — which is what makes `/api` sitting outside `src/proxy.ts`'s matcher harmless: the same call works on the platform host, `{handle}.{root}` and a custom domain, and always answers for the token's store. Both test suites assert it.
- Nothing in auth or in the checkout handoff calls a `"use cache"` helper. The password-page check reads `Store.passwordEnabled`/`storefrontPassword` with a plain query instead of `storefrontLock()`, and `checkoutHandoffUrl` reads the primary verified `Domain` directly instead of `verifiedDomains()`. Those helpers call `cacheLife()`, which throws under Vitest, and a route handler that depended on them could not be tested at all.

**Shapes**
- `{ "data": … }`, with `{ "page": { page, pageSize, total, hasNextPage } }` beside it for a list. Money is an integer in minor units with `currencyCode` next to it, dates are ISO-8601 UTC, ids are the uuid7 strings the admin shows, and every answer carries `X-Request-Id`.
- Errors are one envelope — `{ "error": { type, message, fields? } }` — with `unauthorized` 401, `forbidden` 403, `store_locked` 403, `not_found` 404, `unknown_api_version` 404, `unsupported_media_type` 415, `invalid_request` 400 (unparseable) or 422 (schema or `UserError`), `conflict` 409, `rate_limited` 429 and `server_error` 500. `UserError` messages pass through verbatim, so the API says what the admin says ("Only 2 of Blue Tee available"); a 500 returns its request id and nothing else, and logs the rest.
- `PUT /products/{id}` and `PUT /collections/{id}` are *replaces*, because `saveProduct` and `saveCollection` are productSet-shaped and write every field they are given. So `GET` hands back `document` — the editor's own input — and `PUT` takes that document back, with every key checked for presence first. A partial body is a 422 naming what is missing, not a silent blanking: without that check, a body of `{ title, status, options, variants }` would validate and wipe the description, vendor, type, tags and SEO, and an omitted `handle` would be recomputed from the title, **changing the product's public storefront URL**. `PATCH /customers/{id}` is genuinely partial, because `customerUpdateSchema` is `.partial()` and the service writes only the keys it is sent.
- **A replace does not replace stock.** `getProductForEdit` puts each variant's per-location `available` into the document and `saveProduct` feeds every entry to `setAvailable()`, which is an *absolute* set that writes a `CORRECTION` ledger row — so a document read before three units sold would have put those units back, and the store would believe it held stock it had already shipped. `PUT /products/{id}` therefore drops `variants[].inventory` before it saves: an existing variant keeps the levels it has, a brand-new variant still starts at 0, and stock moves only through `POST /inventory-levels`. An integration test sells between the `GET` and the `PUT` and asserts the level and the ledger are untouched.
- ~~**A manual collection longer than 250 products cannot be replaced.** `getCollectionForEdit` reads its products with `take: 250` (the admin editor shares that limit) while `saveCollection` deletes every product the document leaves out, so a faithful-looking round-trip would silently drop the rest.~~ — **the number is 5000 since Phase 7 wave B, see Appendix W**: `GET` reads through `getCollectionDocument`, whose `productIds` is complete for a CUSTOM collection, so the round trip is faithful and the ceiling is now the document schema's own `.max(5000)` rather than the editor's `take`. Unchanged: `PUT /collections/{id}` reads the collection first and answers 422 naming the count when `productsCount` is over the limit — from a cheap `getCollectionSize` pre-read, before the body is parsed, so a client doing the advertised round trip meets the sentence written for it rather than zod's — and, on the same read, answers 404 for another store's collection instead of letting `saveCollection`'s `UserError` become a 422.

**Endpoints**
- Admin: `GET|POST /products`, `GET|PUT|DELETE /products/{id}`, `GET|POST /collections`, `GET|PUT|DELETE /collections/{id}`, `GET|POST /customers`, `GET|PATCH|DELETE /customers/{id}`, `GET /orders`, `GET|PATCH /orders/{id}` (note and tags only), `GET /locations`, `GET|POST /inventory-levels`. Every one is a thin adapter over the service the admin screen calls, so cache invalidation, events and ledger rows come for free. `POST /inventory-levels` is the groundwork's `setInventoryAvailable()`, the same function the inventory action uses.
- Storefront: `GET /products`, `GET /products/{handle}`, `GET /collections`, `GET /collections/{handle}`, `POST /cart`, `GET|PATCH /cart/{id}`, `POST /cart/{id}/lines`, `PATCH|DELETE /cart/{id}/lines/{lineId}`. The catalog reads go through the theme's own `"use cache"` queries, so a headless client sees exactly what a shopper sees; the whole catalog is `getCollectionProducts(storeId, null, …)`, the "collection with no collection" the storefront already serves.
- `POST /cart` checks every line for sellability *before* it creates anything, so a basket the store can't fill is a 422 and no cart is left behind whose id the client was never told — a blind retry would otherwise double the lines that did go in. The check mirrors the cart module's private `assertSellable`; adding to an existing cart goes straight through `addToCart`, which is one line and atomic already.
- A cart answer carries `checkoutUrl` = `{store origin}/checkouts/recover/{recoveryToken}` — the abandoned-checkout recovery route, which plants the `cart_{storeId}` cookie and lands the buyer on `/checkout`. The API does not reimplement checkout. Cart ids and recovery tokens are bearer capabilities, exactly like the cart cookie; that is safe because the cart view carries no buyer details, and it constrains what may ever be added to it.
- A storefront catalog answer is `Cache-Control: private, max-age=60`, never `public`, and `Vary` names `Authorization` beside `Origin`. The body is chosen by the bearer — the store comes from the token, not from the URL — so every store shares one catalog address, and a shared cache that reads `Cache-Control` for itself (Vercel's Edge Network does exactly that when no `s-maxage` is given, as does a corporate proxy) could otherwise hand one store's products, and its rate-limit headers, to another store's token. A unit test pins the constant and the e2e asserts the header on a live answer.
- The Storefront API answers a **full** CORS preflight (`Allow-Origin: *`, `Allow-Methods`, `Allow-Headers: authorization, content-type`, `Max-Age`) on every route, because a browser sending a bearer preflights every call; an origin header alone would have failed all of them. A unit test asserts the preflight, since no browser step would catch it. The Admin API sends no CORS headers at all.
- A password-protected store answers `403 store_locked` on every storefront endpoint, so a headless client cannot walk around the Phase 4 gate.

**Rate limiting**
- Fixed one-minute windows in `ApiRateWindow`: 120 requests a minute per admin token, 600 per storefront token, and 60 failed authentications a minute per IP *hash* (`sha256(ip + BETTER_AUTH_SECRET)`, truncated — no address is stored). Authenticated answers carry `X-RateLimit-Limit/Remaining/Reset`; a 429 adds `Retry-After`.
- The counter moves in one `INSERT … ON CONFLICT … RETURNING` statement, so two concurrent requests in the same window cannot both miss the row and turn a legitimate call into a 500.
- The failed-auth limiter is deliberately generous, and answers 429 only once it is exceeded: an integration that revokes a token and retries must see its honest `401 unauthorized`, not the limiter. The e2e retries five times after a revoke to prove it.
- Windows are swept opportunistically when a new one is created, and by `/api/cron/jobs`, which now reports `rateWindowsSwept`.

**Deliberate deviations**
- REST, not GraphQL. Shopify's real Admin and Storefront APIs are GraphQL; this is offset `page`/`pageSize` paging (default 50, max 250) with `total` and `hasNextPage`. A `pageSize` past the maximum is *clamped* to it and a page below 1 is clamped to 1, because a client asking for 1000 wants as many rows as it can have; only a value that cannot be read as a number at all falls back to the default. Honest limitation: pages drift when rows change underneath a long walk — cursors are a v2 item.
- `GET /inventory-levels` looks its `locationId` up store-scoped and answers 404 for anything else. `listInventoryRows` scopes variants by store but filters levels with `where: { locationId }` alone, so a foreign or bogus id would otherwise have answered 200 with every tracked variant at `available: 0` — "your stock is zero everywhere" rather than "no such location". No cross-tenant row was ever returned; this is the contract, not a leak.
- The failed-auth window keys on the address the *platform* reports (`x-real-ip`), falling back to the **last** `X-Forwarded-For` entry rather than the first. A proxy that appends to that header leaves the caller in control of every hop but the last, so keying on the first entry would have handed a token-hunter a fresh 60-per-minute window per request. Behind no proxy at all there is nothing trustworthy to read and every anonymous caller shares one window.
- Storefront tokens are hashed and shown once, as above.
- ~~**API writes are attributed to the person who created the token.** The route passes `token.createdByUserId` as the `userId` the services take, so the activity log names a person rather than bucketing the write as "system" alongside checkout and jobs. The groundwork's convention — `Event.attributeToApp` + `appTitle` for non-human writers — is the right answer and is **not done here**: it needs the actor argument of the shared product, collection, customer and order services widened from `userId: string | null` to an actor union, which is a change to files this area does not own. Follow-up: widen that argument, then set `attributeToApp: true` and `appTitle: "<token name> (Admin API)"` on the API path, and show the token in the activity log row.~~ — done in Phase 6, see Appendix U, exactly as the follow-up described. **An Admin API write is now recorded as an app**: `Event.userId` null, `attributeToUser` false, `attributeToApp` true, `appTitle` `"<token name> (Admin API)"`, and the activity log renders it with an "App" tag and can filter by it. `ApiActor.userId` still carries `AccessToken.createdByUserId` — it is what the token screens show. Staff attribution is unchanged and webhook payloads are unaffected.
- Market-aware pricing is not here either. The Storefront API returns base prices straight from the cached storefront queries; per the reconciliation, markets owns adding a market pass to these serializers and to `/api/storefront/search` when it lands, because `/api` is outside `src/proxy.ts` and must resolve a market explicitly rather than inheriting one.

**Out of scope in v1**
No OAuth, app installs or third-party apps — the merchant creates their own tokens. No webhooks here (that is Appendix M; this area only leaves Apps and API as their obvious home). No fulfillments, refunds, captures, cancellations, draft orders, discounts, gift cards, metafields, files or theme endpoints, and no order creation — checkout and draft orders own that. No customer accounts, discount codes, shipping rates or address selection on a storefront cart; the client hands off to the hosted checkout. No per-call audit trail, usage charts, IP allow-lists or HMAC signing. No leaky bucket, cost-weighted quotas or per-endpoint limits.

**Known gaps and risks**
- A token's scopes are a snapshot: it keeps working after the member who created it is downgraded or removed, because it belongs to the store, not the person. That matches Shopify, but revocation is the only remedy — which is why the screen shows who created each token.
- ~~A collection document still carries at most 250 products on `GET`, so a client cannot *read* a longer manual collection in full either; `PUT` refuses it, but the honest fix is a document read of its own without the editor's `take`.~~ — closed for manual collections in Phase 7 wave B, see Appendix W, and by exactly the fix this line names: `getCollectionDocument` is the API's own read, so a CUSTOM collection's `document.productIds` is complete up to the 5000 `collectionInputSchema.productIds` allows, while `getCollectionForEdit` keeps its `take: 250` for the admin editor. An automated (SMART) collection still answers with the editor's 250 on purpose — `saveCollection` writes rules rather than ids for those, so the complete array would be ids nothing reads. The answer's `products` display array still stops at 250 whatever the length.
- `DELETE` on a product, collection or customer is irreversible and skips the admin's confirmation dialogs. There is no separate delete scope: a `:write` token can destroy data, which the create-token dialog says out loud.
- A fixed window allows up to twice the limit across a boundary, and the in-process fast path is per instance on serverless. It is abuse resistance, not a quota guarantee.
- One write per API request on the primary (the counter). Fine at personal scale; the sweep keeps the table tiny.
- Storefront tokens are public by definition: anyone reading the client bundle can enumerate published products and create carts at the token's rate. The limit, the ACTIVE/published filter, the password-page check and rotation are the controls.
- Everything depends on `/api` staying out of `src/proxy.ts`'s matcher. Both suites call the API with another store's Host header, which is the guard.

**Tests**
- `tests/unit/api/tokens.test.ts` — token shape, hashing and the scope algebra, including that a limited member cannot mint `products:write`.
- `tests/unit/api/http.test.ts` — the envelope, every error mapping, the whole-document rule, pagination clamping, the CORS preflight, the `Vary`/`Cache-Control` pair a storefront answer carries, the address the anonymous window keys on, and the window arithmetic.
- `tests/integration/api-tokens.test.ts` — the lifecycle and the route handlers, called directly with real `Request` objects (possible only because the transport uses no `next/server`): scopes, tenancy, the product *and* collection document round-trips, the stock a replace must not rewrite, the >250 refusal, the order note/tags PATCH, the delete of a customer and of a collection, inventory ledger rows and the location check, the cart half of the Storefront API, `store_locked`, and both 429s. It builds its own `user` and `member` rows, because `createTestStore()` makes none.
- `tests/e2e/api-tokens.spec.ts` — the browser and curl together: create a token in Settings › Apps and API, copy it from the one-time panel, read and write the demo store over HTTP, see the same call ignore another store's Host, round-trip a product document, get 403 for a scope the token lacks, rotate the token in the UI and watch the old secret die while the new one keeps the same scopes, then revoke it and get 401. A second test does the storefront half — the catalog endpoints, which cannot be tested any other way, plus a cart and its checkout link. It removes both tokens, the product and the cart it created.

**Fixed in the cross-area review (2026-09-17).** `anonKey` believed `x-real-ip`, then the last X-Forwarded-For entry, with nothing establishing that a proxy had set either. `/api` sits outside `src/proxy.ts`'s matcher, so nothing in the app normalises them: with no trusted proxy in front both are client text end to end — the last forwarded entry exactly as forgeable as the first — and a token hunter rotating either got a fresh 60-failures-a-minute window on every request, which is the one outcome that counter exists to prevent. It now reads them only where something is known to rewrite them (`process.env.VERCEL`, or `TRUSTED_PROXY_HEADERS=1` for a self-hosted deployment) and otherwise every anonymous caller shares `unknown` — the conservative end of the trade, since one noisy address can then spend the window for the rest. vitest.config.ts sets the flag so each case in the API suite keeps its own window, and a unit test stubs it off and asserts that a caller rotating either header cannot split the counter. Separately, `adminOrder` now carries the order's `market` block (Appendix O).

## Appendix M — Phase 5 as built: webhooks

**What a merchant gets.** Settings › Webhooks registers one endpoint per topic. Every matching write POSTs a signed JSON envelope to it, and the endpoint's page shows the delivery log with the exact bytes that were sent, the first 2 KB of the answer, and a Retry button.

**Emission is a chokepoint call, not a sprinkle.** `emitWebhook(tx, storeId, topic, build)` runs inside the transaction of the write that caused it, so a rolled-back write queues nothing: the `WebhookDelivery` row and its `WEBHOOK_DELIVERY` job are written by the same transaction as the order or product. Order topics come almost entirely from `recomputeOrder`, which already loads the order before deriving status and so has both the before and the after state; `placeOrder` and `cancelOrder` pass `{ suppressWebhooks: true }` because a new order is created, not updated, and a cancelled one is cancelled. One merchant action emits at most one `orders/updated`: emissions are deduped by a key held against the transaction client itself, which is what order editing will rely on when it recomputes twice. The key is only ever held against a transaction client — marking the long-lived singleton would suppress that order's updates for the rest of the process, so outside a transaction nothing is marked and the event goes out.

**Topics emitted (18 here; ~~21~~ 23 today).** orders/create, orders/updated, orders/paid, orders/cancelled, orders/fulfilled, orders/partially_fulfilled, refunds/create, fulfillments/create, products/create, products/update, products/delete, collections/create, collections/update, collections/delete, customers/create, customers/update, customers/delete, inventory_levels/update. The rest of the Appendix A.20 list (checkouts, carts, draft orders, discounts, variants in/out of stock, inventory items, themes/publish, shop/update) and the values later areas reserved are in the Prisma enum and marked not-yet-emitted, so no later area needs an `ALTER TYPE`; the settings screen refuses them with "Shopcraft doesn't send that topic yet". Three of those reservations have since been taken: returns/create and returns/update (Appendix P) and order_edits/create (Appendix Q), which is what took the count to 21 — and Phase 7 wave B took it to 23, which is the number `EMITTED_TOPICS.length` is pinned to in tests/unit/webhooks/topics.test.ts. ~~fulfillments/update, fulfillment_events/create and order_transactions/create are still reserved and unemitted.~~ — **23 since Phase 7 wave B, see Appendix W**: fulfillments/update (from `updateTracking` and `cancelFulfillment`) and fulfillment_events/create (from `addFulfillmentEvent`) are emitted, and `orders/updated` still fires beside both, because the rule above only lets a specific topic stand in when no money column moved. order_transactions/create alone is still reserved and unemitted, for want of a `recordTransaction()` chokepoint.

Things a reviewer would otherwise have to find out the hard way:
- `orders/updated` also fires for writes that never reach `recomputeOrder` — the order note, tags, archive/unarchive, tracking edits and delivery-progress events — and for a *regression*: `cancelFulfillment` takes an order from fulfilled back to partly or not fulfilled, which is an update, not progress. `orders/fulfilled` and `orders/partially_fulfilled` are only emitted when fulfillment actually moves forward.
- `refunds/create` hangs off the existing `logOrderEvent(…, "refunded", …)` at the end of the refund transaction, so a card refund Stripe has not answered for yet is reported with that state instead of being withheld.
- `collections/update` also fires from `recomputeSmartCollection` when a rebuild changed an automated collection's membership: membership is part of what such a collection is.
- `inventory_levels/update` is emitted from inside `moveInventory`, the one code path that changes stock, so orders, fulfillments, refunds, reservations and the admin editor are all covered without touching those call sites.

**Cheap when nobody subscribes.** A process-local map (30 s TTL, dropped synchronously on any subscription write) answers "does this store listen to this topic?" from memory. An unsubscribed store costs zero queries and never runs the payload builder — which matters because `moveInventory` fires once per stock line inside the busiest transaction in the app. The honest cost: on a second serverless instance a brand-new endpoint can miss up to 30 s of events and a just-deleted one can still receive for up to 30 s. "Send test" looks the subscription up directly and bypasses the cache, so a merchant can always prove an endpoint works immediately.

**The request.** `POST <uri>`, `Content-Type: application/json; charset=utf-8`, `User-Agent: Shopcraft/1.0 (+webhooks)`, body = `JSON.stringify(delivery.payload)` produced once and both signed and sent. Headers: `X-Shopcraft-Hmac-SHA256` (base64 HMAC-SHA256 of the raw body), `-Topic`, `-Store`, `-Store-Id`, `-Event-Id` (one per event, stable across retries — the receiver's idempotency key), `-Delivery-Id`, `-Attempt`, `-Api-Version`, `-Triggered-At`, and `-Test` only on a Send test. Envelope: `{ apiVersion, topic, eventId, occurredAt, test, shop, data }`. Money in `data` is an integer in minor units with a `currencyCode` on the object carrying it; tax rates stay ppm and discount percentages bps. Never sent: `Order.statusPageToken` (and therefore no customer status-page URL — the token is a capability), gift-card codes or their ciphertext, client IPs, password/session/OTP data, staff user ids. An integration test asserts that deny-list against real order, refund, fulfillment, product and customer payloads, so a field added to any of them later fails loudly.

**Retries and the real cadence.** The handler records the attempt on the delivery row and rethrows, so `runJobs()` owns the backoff (`30 s · 2^(n−1)`, capped at 6 h) and marks the job FAILED at `maxAttempts` (12 for webhooks). The queue drains every ten minutes (`vercel.json`) and the write paths kick it after they commit — including the Stripe webhook route and the inventory action, which the Phase 5 groundwork fixed — so twelve attempts span roughly fourteen hours. On a plan where cron only runs daily, retries wait for that daily drain instead. **A defect this review found, since fixed:** `claim()` in `src/server/jobs/index.ts` compared `Job.runAt` (a `timestamp without time zone` holding UTC) against `now()` (a `timestamptz`), so on a server whose zone was not UTC every backoff shorter than the UTC offset was ignored and a failing job was retried as fast as the queue drained — a failing endpoint burned its twelve attempts in a couple of queue passes. It affected every job type, not just webhooks. Fixed in df22f6b, exactly as prescribed: `"runAt" <= (now() at time zone 'UTC')` in `claim()` and the same for `lockedAt` in `recoverStale()`.

**Auto-disable.** Ten exhausted deliveries in a row turn the endpoint off with a `disabledReason` and a critical STORE `Event` (`webhook_disabled`), which the activity log links to Settings › Webhooks because `subjectPath` routes STORE actions by their prefix. A success resets the counter, and turning the endpoint back on clears both.

**Retry is offered on anything that has not succeeded**, not only on exhausted rows. After a 500 the delivery sits PENDING inside the queue's backoff, and asking a merchant who is fixing their server to wait out a timer would be the wrong shape.

**Secrets.** 32 random bytes, shown once at creation and on rotate, and afterwards only as the last four characters. At rest they are AES-256-GCM sealed under a key derived from `WEBHOOK_SECRET` (falling back to `BETTER_AUTH_SECRET`) — the same envelope as the gift-card codes, duplicated rather than shared because touching Phase 3's crypto to extract a helper would risk the encrypted codes for no visible gain. This is recoverable by design: we sign with it. "Shown once" is a UI discipline and the screen says so. Rotating the server secret without having pinned `WEBHOOK_SECRET` makes every stored secret unreadable; deliveries then fail with an explicit "rotate this endpoint's secret" message rather than silently. Rotation takes effect at once — there is no window where both the old and the new secret verify.

**SSRF.** Every URL is checked when it is saved and again before each POST: https only (http and non-default ports only behind `WEBHOOK_ALLOW_HTTP`), no userinfo, no fragment, at most 2048 characters, and every address the host resolves to is refused if it is loopback, private, link-local, CGNAT, IPv6 ULA or multicast (unless `WEBHOOK_ALLOW_PRIVATE_HOSTS`). IPv6 is classified by number, never by text: the address is expanded to its eight groups first, because `new URL()` rewrites a host like `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]` and node's fetch really does connect to loopback through it — so a v4-mapped, v4-compatible or NAT64 (`64:ff9b::/96`) address is judged as the IPv4 address it carries, in every spelling. Redirects are refused (`redirect: "manual"`), so a 302 cannot be used to reach an internal address. Residual risk, stated rather than hidden: Node's fetch cannot be pinned to the address that was checked, so a DNS rebind between the check and the connect still reaches an internal service. A custom undici dispatcher that pins the resolved IP is the real fix and is deliberately deferred. The two flags are development-only and live in `.env.local` so the 127.0.0.1 receiver in the e2e spec works; `.env.example` says never to set them in production.

**Retention.** `runWebhookMaintenance()` runs from `/api/cron/jobs`: it deletes succeeded deliveries older than 7 days and any delivery older than 30 days, up to 20,000 rows per category per run — sized for the worst case of one cron pass a day, not for the ten-minute cadence — and clears the failure count of an endpoint that has since succeeded.

**Reserved and unused.** `WebhookSubscription.includeFields`, `metafieldNamespaces` and `filter` exist per Appendix A.20 and are ignored: every delivery carries the full payload and no metafields. `apiVersion` is stored but a subscription cannot pin an older version — there is only `2026-09`. There are no custom headers, no per-endpoint auth beyond the HMAC, no batching, no compression, no delivery-order guarantee and no replay of a range of past events; receivers dedupe on `X-Shopcraft-Event-Id`. A store may register 25 endpoints, enforced in `createSubscription` (a count cannot be an index).

**Placement.** Settings › Webhooks is a top-level settings section, like Shopify's, and because `settings:read`/`settings:write` gate the whole thing — today only owner and admin hold write. It is not under Notifications; Next would in fact resolve a static `/settings/notifications/webhooks` ahead of the sibling `[kind]` segment, so nothing forced the choice. Pointing a webhook at any server streams this store's orders and customers to it, which is a real data-exfiltration path; the `Event` row written on every subscription change is its audit trail.

**Left out on purpose.** Managing subscriptions over HTTP belongs to the Admin API area. `StorefrontEvent` and the `/api/events` beacon stay Phase 3's analytics stream and are untouched.

**Fixed in the cross-area review (2026-09-17).** `orders/fulfilled` and `orders/partially_fulfilled` were emitted whenever the *derived* fulfillment status rose — and a refund, or an order edit's removal, that takes the last **unshipped** units off an order raises it to FULFILLED without anything having shipped, because `fulfillmentStatus()` reads FULFILLED from "nothing remains and something shipped". So a plain refund of the last unshipped unit announced a shipment that never happened; worse, because a specific topic stands in for `orders/updated`, it also swallowed the update that carried `financialStatus`, `totalRefunded` and `currentTotalPrice`, and a receiver syncing order state on `orders/updated` never heard that money had moved. `emitOrderTransition` now decides progress from units this write actually shipped — `recomputeOrder(…, { unitsFulfilled })`, passed only by `createFulfillment` and defaulting to none, so a path that ships and forgets loses the specific topic rather than inventing one — and a fulfillment topic only stands in for `orders/updated` when no money column moved with it, since a shipment moves none. Pinned by an integration test that subscribes to **all** `EMITTED_TOPICS` and counts what a real shipment, a refund of the last unshipped unit and an edit's removal each send. The two SSRF bypass flags are now unreachable when `NODE_ENV === "production"` rather than only documented against: together they switch the URL guard off, and what a delivery reads back is shown in Settings › Webhooks, so on a deployed instance they would be a non-blind read-SSRF. The "never sent" deny-list moved to tests/support/webhook-secrets.ts and is held over the `order_edits/create` envelope too. An order payload now carries a `market` block (Appendix O). `topicLabel` and `isEmittedTopic` are gone — nothing had ever called them.

## Appendix O — Phase 5 as built: markets

A market is a set of countries, one price adjustment in basis points, and — optionally — a currency
the storefront prints with a rate the merchant types. Settings › Markets is where they live.

**One invariant, two chokepoints.** Every money value that leaves the server toward the browser is
already *market money*; the client only formats. The adjustment is applied in exactly two places, so
the displayed price and the charged price cannot drift: the mappers `applyMarketToCard` /
`applyMarketToProduct` where a cached storefront query's result enters the render, and
`loadCheckoutContext`, which builds `CheckoutCartLine.unitPrice` as
`marketPrice(variant.price, bps)`. Because the adjustment arrives as the unit price, everything
downstream is already right — discounts, tax, the frozen snapshot and its hash, `paymentKey`,
`LineItem.originalUnitPrice`, refunds. Cached reads stay market-independent: there is no per-market
cache entry anywhere, and a collection's price filter converts the typed bound back with
`toBaseAmount()` before it reaches the cached query.

**The primary market** is the catch-all for every country no other market claims, pinned to the
store currency and a zero adjustment, so "the variant's price" always means "the price in the
primary market". It cannot be edited, deactivated, given countries or removed, and the screen says
why. `seedStoreDefaults` creates it, the groundwork migration backfilled every existing store, and a
store with **no** `Market` rows at all still works — `pickMarket` answers null and every caller falls
back to `baseMarket(storeCurrency)`. That fallback is load-bearing, not a nicety: `createTestStore()`
runs no store seed, so the whole integration suite depends on it.

**Resolution costs non-market stores nothing.** `storefrontMarket()` copies the shape of `isLocked()`:
it awaits the cached `marketRouting(storeId)` first and, when the store has no non-primary ACTIVE
market, answers from that alone. Only a store that actually routes a country somewhere else reaches
for `cookies()` and `x-vercel-ip-country` — so adding markets deferred no storefront route and no
`generateMetadata` of any ordinary store to request time. The country itself is, first hit wins: the
`sc_country_{storeId}` cookie (written by `setShippingAddressAction`, the only place it is written),
then the edge header, then `Store.countryCode`; each is run through the same "two letters, not XX"
rule `countryFromHeader` already applies.

**The cart re-resolves, it does not remember.** `Cart.marketId` is refreshed on `ensureCart`, on
`getCart` and at the top of the checkout service's `load()` — from the shipping address's country
when the cart has one and from the request otherwise. Carts live 30 days, so pinning the market at
creation would have let a cart made before the merchant created a market price at yesterday's rules
next to a catalogue pricing at today's. `setShippingAddress` re-resolves inside its own transaction,
and the `retireOpenPayment()` already at the end of it cancels an intent frozen at the old price —
the changed line prices change `paymentKey`, so the buyer is told "your order changed" rather than
charged the old amount. Both cart views print the *cart's* market rather than the page's, which is
the honest answer when an address in one market is being bought from a page in another.

**Presentment is display-only, and exactly this far.** The buyer is always charged
`Store.currencyCode`: the PaymentIntent, every `Order`/`LineItem`/`OrderTransaction`/`Refund` column,
every email and the whole admin stay in it. When a market has a display currency, the catalogue and
the cart print the converted figure with its code ("€59.68 EUR") and an "Approximate — you'll be
charged $55.00 USD at checkout" line under the product price and in the cart summary. The checkout
prints the store currency only, with one line above the order summary ("Prices at checkout are in
USD."). The JSON-LD `offers` stay in `Store.currencyCode` **with** the market's adjustment applied —
that is the number Stripe will charge and the one the page promises; publishing a merchant-typed
approximation as structured data would advertise a price nobody can be charged.

**The rate is a `Decimal(18,6)`, not micros in an `Int`.** `Market.displayRate` and
`Order.presentmentExchangeRate` hold it; `Int` micros would have capped the rate at ~2147 display
units per 1 store-currency unit, which USD→VND (~25,000) and USD→IDR (~16,000) exceed. It is carried
as a decimal *string* from the column to the browser and converted in `BigInt`, rounded half up once,
so a price never drifts by a minor unit depending on where it was converted. Rounding is per unit and
then multiplied by the quantity, because refunds and proration already assume
`line total = unit × quantity`.

**What the order remembers.** `marketId`, `marketPriceAdjustmentBps`, `presentmentCurrencyCode` and
`presentmentExchangeRate` are written by `placeOrder` from the frozen snapshot, so an order still
explains its own prices after the market is edited or deleted (both relations are `SetNull`). The
snapshot carries them as optional fields at version 1 — omitted entirely when there is nothing to
say — so snapshots frozen before this change still parse and a store with no markets hashes exactly
as it did before. `placeOrder` checks the market still exists before writing the foreign key: a
market deleted between the price freeze and the payment must not fail a write whose money has already
been taken. The admin order page gains one read-only "Market" card; nothing on it is converted.

**`/api` resolves its own market.** `/api` sits outside `src/proxy.ts`'s matcher, so those routes
inherit no `StorefrontContext`: `marketForStore()` resolves from the token's store plus the request's
cookie and edge header. `/api/storefront/search` (the header dropdown, whose prices go through the
same `money()` as the rest of the page) and the Storefront API's product, collection and cart
serializers all return market money in `currencyCode`, and the object-shaped answers carry a `market`
block naming the adjustment and the presentment pair. The Storefront API does **not** convert: a
headless client is handed the number the hosted checkout will charge and enough information to print
whatever it likes. This closes the gap Appendix N recorded.

**Events.** `market_created`, `market_updated`, `market_activated`, `market_deactivated` and
`market_deleted` are STORE-subject `Event` rows, which the groundwork's `subjectPath` prefix table
already routes to `/settings/markets`. Status is evented in its own right: activating a market
changes the price every buyer in those countries sees.

**Deliberate deviations and known gaps**
- **No per-variant price lists.** One uniform bps adjustment per market. A price table per market
  needs a price-resolution layer inside every catalogue query and every cache key — Appendix I's
  "hardest retrofit". The bps adjustment gets the behaviour with one multiplication at two places.
- **No charging in another currency**, no FX feed, no automatic rate refresh, no `.99` rounding
  rules. A stale rate misprints a catalogue figure; it can never mis-charge an order.
- **No per-market domains, subfolders or languages.** `subfolderSuffix` and `defaultLocale` exist as
  A.16 declares them and nothing reads or writes them.
- **No visitor-facing country or currency picker.** Routing is the checkout address, the edge header
  and the store's own country.
- **No per-market catalogues, shipping zones, duties, payment methods or tax overrides.** Those keep
  working off the destination address. The consequence to know: a market's adjustment moves the
  subtotal that shipping-rate conditions and free-shipping thresholds compare against.
- **Fixed-amount discounts, gift cards and shipping rates are not adjusted** — they are
  store-currency values. Percentage discounts scale, because they apply to the adjusted line prices.
  The integration suite pins both.
- **Draft and admin-created orders** pass no market, so they record `marketId = null` and price at the
  primary market's rules. Behaviourally identical to recording the primary market; the column simply
  does not name it.
- **No markets in analytics.** `StorefrontEvent` gets no `marketId`.
- The edge header is trusted the way `/api/events` already trusts it, so off Vercel a visitor can
  choose the market their catalogue is priced in. Bounded: it only matters with a *negative*
  adjustment, and the moment a shipping address is saved the cart is re-resolved from the destination.
  A digital-only cart never gets an address, so its market stays whatever the header resolved.
- A market's countries and a delivery profile's zones are separate lists that can drift: a merchant
  can make a market for a country they do not ship to, and the checkout then refuses the address with
  "We don't ship to this country yet" — honest, but not obvious from the Markets screen.
- Changing `Store.currencyCode` after markets exist invalidates every typed rate. The screen warns
  about it whenever any market converts, and a market left displaying the store's own currency is
  flagged in red and has its conversion ignored rather than applied.
- A store may have 20 markets, enforced in `createMarket`.

**Tests.** `tests/unit/commerce/markets.test.ts` (the pure engine and the form's rules: rounding,
routing precedence, the country fallback chain, conversion across 0/2/3 minor-unit currencies and a
rate an `Int` could not have held, the `toBaseAmount` round trip);
`tests/integration/markets.test.ts` (the primary market's rules and its partial unique index, the
country clash by name, delete giving countries back, a +20% market through cart → totals → placed
order with every column asserted, a country change moving the cart and changing `paymentKey`, a cart
made before the market existed, percentage vs fixed discounts, and a store with no markets at all);
`tests/e2e/settings-markets.spec.ts` (its own store: the two refusals a merchant meets, `€59.68 EUR`
with the approximation line under `x-vercel-ip-country: IS` against `$50.00` without it, a real
checkout whose order stores USD/1000/EUR/1.085, and deleting the market putting the storefront back
without touching the order).

### Appendix O, after review

The review of Appendix O found one thing that would have failed in production and a handful worth
fixing while the file was open. All of it is behaviour, not schema: still no migration, still no
Prisma model touched.

- **Saving a big market could time out and roll back.** `updateMarket` wrote its country list with
  one awaited upsert per country inside an interactive transaction with the default 5-second budget.
  Against localhost that is invisible; against a hosted database at ~20ms a round trip, a market
  holding "Europe" or "rest of world" spends the whole budget before the row is saved and the
  merchant gets a raw `P2028` instead of a sentence. The list is now rewritten in two statements
  (`deleteMany` + `createMany`), the same shape `createMarket` always had. An integration test saves
  a market holding every country there is, and then narrows it back to two.
- **Two people saving at once got a raw unique-constraint error.** The handle and country checks ran
  before the transaction, so a crossing save fell through to the index. They now run inside the
  write's own transaction, and a `P2002` from either index is turned back into the sentence the
  merchant was meant to read ("Iceland is already in the Nordics market"), or, if the clash has
  already been undone, into "your markets changed while you were editing".
- **The cart path stopped paying for the same two rows over and over.** `getCart` was reading the
  cart twice — once to re-point its market, once for the view — and the store row and market rows on
  every call, while the header's cart count and the cart page's own section both call `getCart` in
  one render. The market now resolves from the row the caller has already loaded, and the store and
  market reads are shared across a request with React's `cache()`. A store with no markets is back
  to roughly what it paid before markets existed. What was *not* done is an early exit that skips
  the cart's own `marketId` update: the checkout prices from `Cart.market`, so a cart left pointing
  at a market the merchant has since turned off would be priced by it.
- **Predictive search is public and unauthenticated**, and every keystroke was making two uncached
  queries. It now resolves the market through the render path's cached, tagged read
  (`storefrontMarket`), so a visitor's typing costs one uncached query — the store lookup. It still
  has no rate window of its own; the versioned Storefront API routes have one and this does not.
- **Editing an exchange rate no longer disturbs a checkout in progress.** The payment key hashed the
  presentment pair, so retyping a display-only rate told every buyer mid-checkout that "your order
  changed" and retired a perfectly good PaymentIntent for the identical amount. `hashSnapshot` now
  hashes only what can be charged; the snapshot still stores the pair, and the placed order still
  records it. A store with no markets hashes exactly as it did before.
- **A market left displaying the store's own currency** (the state the page flags in red) lost its
  currency and rate on any unrelated edit: the `<select>` filters the store currency out, so the
  stale value matched no option and saving wrote null. Its current currency is now always in the
  list.
- Smaller: the approximation sentence ("you'll be charged $55.00 USD at checkout") is worded once, in
  `ApproximateNote`, and the product page and both cart views render it — the dead `note` prop on
  `<Price>` is gone; the Markets form's "$50.00 → $55.00" preview calls `marketPrice` instead of
  repeating the arithmetic; and the catch around `cookies()`/`headers()` now swallows only Next's
  "called outside a request scope" (E251) and rethrows everything else, so a framework control-flow
  error can never be eaten by the market lookup.

**Tests added.** `tests/integration/markets.test.ts` 11 → 17: the dynamic-API short circuit is
pinned directly (with `cookies()` and `headers()` counted, a primary-only store and a draft market
both resolve without touching either, and an active one touches both), a market holding every
country, a rate edit that leaves the payment key alone next to an adjustment that moves it, the
`placeOrder` guard for a market deleted between the price freeze and the payment, and the market an
`/api` caller is in reaching the serializer's `market` block and its adjusted prices.
`tests/e2e/settings-markets.spec.ts` now opens the header search from Iceland and reads €59.68 EUR
in the dropdown — the one surface where a second market resolution could have disagreed with the
page behind it.

**Fixed in the cross-area review (2026-09-17).** Markets landed after webhooks and the Admin API and never extended their *order* shapes, so nothing on the wire named the adjustment baked into an order's prices: an integrator reconciling a $60.00 line against a $50.00 catalogue price had nothing at all to go on, although the row remembers all four columns. `orderMarketInfo()` in src/lib/commerce/markets.ts now gives `orderPayload` and `adminOrder` the same `{ id, priceAdjustmentBps, presentmentCurrencyCode, presentmentExchangeRate }` block `storefrontMarketInfo` already gave the Storefront API — one vocabulary across all three — with the rate as a string, because it is a `Decimal(18,6)` on the row, and display-only, next to money that is all in `currencyCode`.

`/api/storefront/search`, the header's predictive search, was the one storefront endpoint that skipped the Phase 4 password gate — a Phase 1 route that this area rewrote for the market pass without noticing it had none. A closed store's published catalogue (titles, handles, market prices, image URLs) was readable by any anonymous caller holding the store id, and the store id needs no head start: the password page itself ships it in its RSC payload. It now makes the same plain `passwordEnabled`/`storefrontPassword` check src/server/api/auth.ts uses — a plain query, not `storefrontLock()`, whose `cacheLife()` a route handler cannot call — and answers the empty dropdown; and it takes a slot in the anonymous rate window the rest of `/api` has, which it had no share of at all.

The order editor's "Add items" picker priced every variant at the raw catalogue price while the line it was about to create was priced with `marketPrice(…, order.marketPriceAdjustmentBps)`: $25.00 in the dialog, $30.00 the moment it landed in the list. `ProductPicker` now takes an optional `priceAdjustmentBps` (draft orders pass none and are unaffected), which is what the screen's already-loaded `marketPriceAdjustmentBps` was for.

## Appendix P — Phase 5 as built: returns

A real `Return` on an order (REQUESTED / OPEN / CLOSED / DECLINED) with `ReturnLineItem` rows, so
"the customer is sending these units back" stops being implicit in a refund's `restockType = RETURN`.
A return moves units; the refund engine still moves every penny.

**The one rule everything else follows: stock comes back at receipt, not at refund.** "Receive items"
is the only place a return touches stock, through `moveInventory` with reason `RESTOCK` or `DAMAGED`
and `referenceDocumentUri: return:<id>`. That makes the double-restock hazard decidable, and it is
decided in the service, not in the UI:

- A refund that carries `returnId` must use `NO_RESTOCK` for that return's lines — those units are
  already on the shelf — and is capped at `min(ReturnLineItem.quantity − refundedQuantity, shipped
  units not yet refunded)`.
- **Every** refund, return-linked or not, is capped: a `RETURN` restock may not cover more shipped
  units than `restockableFulfilledUnits()` allows, which is shipped-and-unrefunded units minus the
  units a return has already restocked or written off as damaged (its own settled refunds added
  back). A refund screen left open in another tab before a receipt now gets "Only 2 of X can be
  restocked; the rest came back on a return and is already in stock" instead of silently doubling
  the stock. The UI guard is cosmetic; this one is load-bearing.
- The cap is **per unit, not per line**: `RefundLineView.restockableUnits` sits next to `unfulfilled`,
  so a line of 3 with 1 unit already returned still offers Restock for the other 2.

**createRefund's unfulfilled-first attribution was wrong for a partly shipped line**, and returns is
where it had to be fixed. `refundInputSchema` gained a per-line `fromFulfilled` flag ("these units
have shipped; leave the fulfillment order alone"), which a refund sets for its return's lines by
itself. Without it, refunding the 2 shipped units of a line of 3 stripped the third — still-unshipped
— unit off the open fulfillment order and destroyed its committed stock, and the buyer lost an item
they were still waiting for. Two smaller things followed: the unshipped count is now read from the
open fulfillment orders (`min(currentQuantity, openRemaining)`) rather than from
`currentQuantity − fulfilledQuantity`, which stops being true once shipped units have been refunded;
and the integration suite has a 3-ordered / 2-shipped case asserting the fulfillment order still
holds its unit afterwards.

**Quantities.** `returnableQuantity()` (pure, `src/lib/commerce/returns.ts`) = shipped units, minus
what live returns hold, minus shipped units a *plain* refund already sent back. A REQUESTED or OPEN
return holds everything it asked for; a **CLOSED one holds only `max(receivedQuantity,
refundedQuantity)`**, so closing a return the customer never posted gives the units back and the
parcel that turns up a week later can still be recorded. DECLINED holds nothing. The engine needs
the line's open fulfillment-order remaining quantity to tell "refunded an unshipped unit" from
"refunded a shipped one" — `refundedQuantity` alone cannot.

**Deliberate calls**
- Refunding approved-but-not-yet-received units is allowed (capped at `ReturnLineItem.quantity`,
  defaulted on screen to what has arrived): merchants do refund on proof of postage, and it is safe
  because only a receipt ever restocks.
- REQUESTED is reached from the admin ("Record a return request"), then Approve or Decline. There is
  no self-serve return button, so nothing in the enum is unreachable.
- There is no CANCELLED status: a return nothing came back on is **closed**, which frees its units.
- **An order with a REQUESTED or OPEN return cannot be cancelled** — `cancelOrder` refuses with
  "Close or decline return #1001-R1 before cancelling this order", before and again under the order
  lock. The alternative (cancelling closes the return) would decide for the merchant what happens to
  goods that are already in the post; refusing is reversible and says why. The More actions menu
  disables Cancel order with the same sentence.
- A receipt bumps `Order.updatedAt`. The refund screen keys its draft on that value precisely so a
  draft written before the stock moved is dropped.
- `lockOrder`/`TX_OPTIONS` come from `orders/core.ts` (the groundwork move); `done()` stayed in
  operations.ts and is now exported, because core.ts may not import the cache or the job kick —
  notifications import core, so that would close a cycle.

**Screens.** Orders › Returns lists every return with status tabs, search and paging, and links to
`/orders/{id}#return-{returnId}`: there is no separate return detail route, the order page is it.
The order page grows one card per return (status badge, per-line requested/received/restocked/
refunded, Approve/Decline, Receive items, Close, Refund) and a "Return items" button next to Refund.
`/returns/new` records the units, a reason per line and a note, as a return or as a request;
`/returns/receive?r=` counts items in with a disposition each (Restock / Damaged / Don't restock, one
location for the receipt) and closes the return when nothing is outstanding. Untracked lines say so
and take no disposition. Everything is `orders: ["write"]`; the money keeps needing `orders:
["refund"]`, which the refund screen already checks.

**Buyer-facing.** The order status page shows "Return requested" / "Return in progress" / "Return
complete" with the items, units and the money that went back. Declined returns are never shown, and
the buyer can do nothing from there — v1's customer-facing half is read-only.

**Webhooks.** `returns/create` and `returns/update` are emitted now (20 topics, up from 18) with one
payload builder: quantities, reasons, the order it belongs to and `refundIds`, never money that the
refund payload already carries. `returns/update` fires on approve, decline, receipt, close and on the
refund that settles the return — from inside the same transaction as the write, like every other
topic. A return deliberately emits no `orders/updated`: nothing in the order payload changes, and the
stock a receipt moves already has its own `inventory_levels/update`.

**Left out on purpose.** Return shipping labels and reverse deliveries (no carrier integration
exists), exchanges (they need order editing), customer-initiated requests, return policies and
eligibility windows, restocking fees, inspection conditions beyond the three dispositions, a receipt
object per shipment, returns on draft orders, a Returns column on the Orders list or any
denormalized counter on `Order`, return-specific emails (money going back is already `ORDER_REFUND`),
and returns in the Admin/Storefront API.

**Known gaps and risks**
- Returnable quantities are derived from denormalized counters (`LineItem.fulfilledQuantity`,
  `refundedQuantity`, `FulfillmentOrderLineItem.remainingQuantity`) that Appendix I already flags as
  reconcile-job territory. Cancelling a fulfillment under an existing return lowers the pool, which
  is why `returnableQuantity` floors at 0 and no service call throws because a return exists.
- A CLOSED return holding `max(received, refunded)` is the honest answer, but it means a return that
  was refunded without ever arriving keeps holding those units after it is closed. That is deliberate:
  the money says the units are settled.
- Receipts are per return, not per parcel: two shipments against one return are two receipts and one
  `return_received` event each, with no record of which box arrived when.

**Tests.** `tests/unit/commerce/returns.test.ts` (22) covers the quantity rules — the closed-but-empty
return, the refund counted once when it settled a return, refunds of unshipped units ignored, the
restockable cap with damaged and settled units, and every legal and illegal transition.
`tests/integration/returns.test.ts` (14) runs the whole area against Postgres: the receipt's single
ledger row, damaged/no-restock/untracked dispositions, the linked refund that moves no stock, the
stale-tab refund that is refused while the rest of the line still restocks, the partly shipped line
whose fulfillment order survives its refund, refunding before the parcel arrives, tenancy, and the
cancel guard. `tests/e2e/orders-returns.spec.ts` walks a demo-store order from fulfil to return to
receipt to two refunds, asserting stock as a delta and leaving the demo store's stock where it found
it.

### Appendix P, after review

The review found one real defect and three smaller ones. All four are fixed; the numbers above still
hold, with these corrections.

- **The refund screen read shipped and unshipped units differently from the service.** `createRefund`
  takes a line's unshipped count from its open fulfillment orders, but the screen's loader still used
  `currentQuantity − fulfilledQuantity`, which stops being true once a refund has taken shipped units
  off the line — exactly the state a return-linked refund creates. On a line of 3 with 2 shipped,
  returned, received and refunded through the return, the screen read the buyer's remaining unit as
  *shipped*: Restock was forced off, and the only refund a merchant could make there would have
  released the unit from `committed` without putting it back on the shelf, quietly losing one unit of
  on-hand stock. The loader now derives the same number the service does (and treats a line the
  refund settles a return for as shipped units only, as the service does). An integration test builds
  that state and asserts the view model, and fails on the old formula.
- **Money could go back on a return nobody had agreed to.** "Refund" was offered for a REQUESTED
  return, and Decline still worked afterwards. The refund is now gated on OPEN or CLOSED in the return
  card, on the refund route, and — the guard that matters — in `createRefund` itself, which answers
  "Approve return #1001-R1 before refunding it".
- **The Returns list's status tabs counted the whole store** while the table below them was filtered
  by the search box. The `groupBy` now uses the same search clause as the rows.
- **The refund screen re-previewed on mount when opened from a return**, leaving the Refund button
  disabled for a debounce plus a round trip to recompute numbers the page had already computed. The
  preview is now keyed by the request the page previewed.

**Left as it is, deliberately.** The reviewer also asked for `restockableFulfilledUnits()` to stop
subtracting a unit twice when a return restocked it and a *plain* (unlinked) refund then settled it.
Nothing records which shipped unit an unlinked refund was for, so the engine has to guess. It keeps
guessing "a unit still with the customer", which can refuse one legitimate goodwill restock later and
makes the merchant adjust stock by hand. The other guess frees a unit the receipt already put back,
and because each such refund frees another one, a run of them can add more to `available` than ever
shipped — invented stock nobody can find, with no message. Recording disposition per refund would
settle it properly and needs a column, so it waits for a schema change. The behaviour is pinned by a
unit test and the cap's message now says "the rest has already come back on a return or been
refunded".

**Tests added.** `tests/unit/commerce/returns.test.ts` 22 → 23 (the unlinked-refund guess);
`tests/integration/returns.test.ts` 14 → 17 (the refund screen's view model in the state a
return-linked refund creates, the approval gate over `createRefund`, and the `returns/create` /
`returns/update` deliveries queued with their payload and held to the webhook deny-list). The Returns
list's tab counts are asserted against a search in the existing listing test.

**Fixed in the cross-area review (2026-09-17).** Both return screens gated on `orders: ["read"]` while all five actions behind them require `orders: ["write"]` — contradicting the Screens paragraph above. The built-in `limited` role holds `orders: ["read"]` and no `orders: ["write"]`, so such a member could open "Record a return request" and "Receive items" by URL, fill either in, and read the store's active locations (nothing else they can open lists them) before being refused at submit. Both pages now gate on write, like the sibling edit screen, and tests/e2e/staff-permissions.spec.ts walks the limited member into all three.

`unitsHeldOnOrder()` joins `unitsHeldByReturn()` in src/lib/commerce/returns.ts: a return whose refund has settled holds nothing more on the order, because those units left `currentQuantity` when the refund committed, and subtracting them from it again is double counting. That double count is half of what made a settled return freeze the rest of a line for the order editor (Appendix Q).

tests/e2e/orders-returns.spec.ts now places its order under its own buyer address and deletes it in `afterAll` with tests/support/cancel-orders.ts, so the Returns list and the demo order list stop growing a fulfilled, part-refunded order with a CLOSED return on it on every run. (`cancelOrder` passes straight through such a return: it refuses only a REQUESTED or OPEN one, and refunds only lines that still have units.)

## Appendix Q — Phase 5 as built: order editing

Items added to a placed order, and unshipped items taken off it, in one merchant save on
`/store/{handle}/orders/{id}/edit`. An `OrderEdit` row records what happened, the `LineItem` rows it
added point back at it, and the `Refund` it created is linked to it.

**The money has two halves and they are never netted.** The design started with one figure — "the
customer owes X" *or* "Y goes back" — and that figure cannot exist. `createRefund` with
`amount: null` refunds `suggestRefund`'s own total, capped at what the order received, so on a paid
order a save that adds one item and removes another really does send money back *and* leave a
balance owed, both at once. Netting them would mean passing `createRefund` an explicit amount, which
records a `REFUND_DISCREPANCY` adjustment — money the order claims was refunded for no item, and
exactly what the area's own invariant forbids. So `planOrderEdit` returns `amountDue` and
`amountToRefund` as independent numbers, the summary card prints both with a sentence each, the
`OrderEdit` row stores `added*` and `removed*` side by side, and the timeline entry names both:
`Order edited: added 1 × Canvas Tote ($32.00 owed); removed 1 × Everyday Tee - S / Sand ($28.00
refunded)`.

**The balance the screen promises is the balance that is written.** "Customer owes" is
`plan.newTotalOutstanding`, which repeats what `recomputeOrder` will do — `max(0, max(0,
newCurrentTotal − refund discrepancies) − (netPayment − amountToRefund))` — rather than adding the
added items to the old balance. The two are not the same whenever the removal cannot be fully
refunded: `createRefund` lowers `currentTotalPrice` by the removed units' full value while only
sending back `min(that, received − already refunded)`, so on an unpaid, partly paid or already
partly refunded order the difference comes *off the balance* instead of going back on a card. The
plan therefore carries `netPayment` and the order's `REFUND_DISCREPANCY` total, and the screen prints
the answer instead of a subtraction of its own. (A card refund settles a moment after the save, so on
a Stripe order that figure is the balance once Stripe confirms.)

**Removals are an explicit delta list.** `removals: [{ lineItemId, quantity }]` means "take one of
this line off", not "this line's new quantity is one". That is what makes "does this edit remove
anything?" decidable from the raw input, so `saveOrderEditAction` asks for `orders: ["write",
"refund"]` only when something is being removed and the built-in `staff` role (write, no refund) can
still add items — the screen hides the remove controls for them and says why. Absolute quantities
would have made every submit look like a removal, because admin forms send every line.

**Added units become a new line, never a bigger one.** The refund engine prorates with
`round(total × (already + q) / Q) − round(total × already / Q)` over `LineItem.quantity` and
`discountedTotal`, so raising a line's quantity after a partial refund would silently re-price
history. A separate row keeps every earlier refund exact and makes "what did this edit add" a query
rather than a diff. Two rows for the same variant is the visible cost and it is deliberate; the order
page marks the newer one "Added by an edit".

**Three transactions, and what each of them re-checks.** The order row lock cannot span them, so
every check is made again where it is relied on:

1. **The additions.** Lock the order, re-plan the whole edit against live rows, create the
   `OrderEdit` anchor, then write the added lines under the same `InventoryLevel` lock `placeOrder`
   takes — sorted `inventoryItemId`, `ORDER BY "inventoryItemId", "locationId" FOR UPDATE` — so an
   edit and a checkout for the last unit serialize and the two can never deadlock. The DENY stock
   gate runs *here*, under that lock and against the location the units actually leave, and before
   any money has moved: a line that has sold out since the preview stops the save with nothing
   written.
2. **The removals**, through `createRefund` unchanged, with `amount: null`, the edit id as its
   idempotency key and one new option: `expectFulfilled`, the `fulfilledQuantity` per line as the
   plan saw it. Without it, a fulfillment shipping in the window between the two transactions makes
   the refund take the money back while moving no stock and touching no fulfillment order —
   `fromUnfulfilled` computes 0 and a `CANCEL` restock skips the fulfilled branch. The plan the
   merchant saw is the contract, and a shipment in that window voids it.
3. **The short one that applies it**: link the refund, store the removed figures, set `appliedAt`,
   write the timeline entry, emit.

**Totals.** Additions raise the as-placed columns (`totalLineItemsPrice`, `subtotalPrice`,
`totalTax`, `totalPrice`, `totalWeightGrams`) *and* their `current*` twins; removals keep lowering
only the `current*` ones, through the refund. Those columns therefore mean "everything ever ordered"
rather than "the cart at checkout" — checked against every reader: `financialAggregates` compares
against `currentTotalPrice` on open orders, analytics sum the `LineItem`/`TaxLine` rows rather than
the columns, `suggestRefund` reads line and shipping rows, and `Discount.totalSales` is
placement-only. `recomputeOrder` then derives everything else, so `totalOutstanding` is exactly what
the added items cost and `Customer.amountSpent` rises with them, before the money arrives (Appendix J's
rule). **Mark as paid** is what collects it: the payment card now offers it when an edit has added
something, which is the one case where an already-paid order owes money again.

**Where an added line goes, and what it costs.** Priced with `marketPrice(variant.price,
order.marketPriceAdjustmentBps)` — the order's own market, not the raw catalogue price, so an item
added to an order placed at +20% costs what the buyer paid an hour earlier. Taxed by `computeTax`
over the added lines only, with the order's stored `taxesIncluded`/`taxExempt` and the rates for the
address it was taxed at (pickup → shipping → billing → store, Appendix H); existing tax lines are
never recomputed, so an edit after a rate change can leave two rates with the same title on one order
and the payment card groups by `(title, ratePpm)` so it still reads correctly. Each added `TaxLine`
carries `orderId` as well as `lineItemId` — `orderId` is required, and it is also what the payment
card sums. No discount at all, and the screen says so. The line joins an open fulfillment order of
the kind the order already has (a PICK_UP order's line a PICK_UP one at the pickup location, a
shipping order's a SHIPPING one) **when that location can actually supply it**; otherwise it is
routed with `routeLines`/`indexStock` the way `placeOrder` routes a new order's, and gets a shipment
of its own. Joining is a preference, not a rule: on a multi-location store a DENY item stocked at the
other warehouse would otherwise be refused outright and a CONTINUE one committed where the stock
never was, driving that location negative while the units sat untouched elsewhere. A shippable line
no location can supply still joins the open shipment rather than opening one for nothing, and a
pickup or non-shippable line has no choice of location at all. Because routing never splits a line,
the stock the screen reports for a shippable variant is the most any one location holds; the
authoritative gate is the one under the `InventoryLevel` lock, against the location the units really
leave. `fulfillmentOrders` are read oldest-first so the preview and the save pick the same one. Stock
moves `available −q / committed +q` with reason `ORDER_PLACED` and `referenceDocumentUri:
order:<id>`.

**One id for the whole submission.** `crypto.randomUUID()` in the form becomes `OrderEdit.id` and the
linked `Refund`'s id. A UUID because `refundInputSchema.idempotencyKey` is `z.uuid()` and a ZodError
raised inside `createRefund` is not something `guarded()` converts — the merchant would get a crash
after the anchor row was already committed. The form keeps the id until an edit actually applies —
**on a refusal as well as on a lost response**, because a refusal is not evidence that nothing was
written: the first transaction commits the added items before anything knows the removal half will
go through. Dropping the id there is what would put a second copy of those items on the order.

So a retry resumes rather than restarts, from either of the two points an attempt can die:

- *after the additions* — the additions are not re-planned (that would gate them against the stock
  they already took) and only the removals are tried again;
- *after the refund* — the removals are not re-planned either. Re-planning them would measure them
  against rows the refund has already decremented, find nothing removable and refuse the edit with a
  message that isn't true ("it has shipped"), for ever. The resumed attempt reads the removed figures
  off the committed `Refund` and goes straight to applying the edit.

A refusal from the refund half therefore says so in as many words ("The items you added are already
on this order; change what you're taking off and save again to finish the edit") instead of telling
the merchant to start again, and the timeline entry is built from the rows the edit wrote rather than
from the plan the last attempt happened to make — a resumed edit still describes both halves.

**What it refuses.** Cancelled and archived orders. Removing more than
`min(currentQuantity − fulfilledQuantity, open fulfillment-order remaining, currentQuantity − units a
live return holds)` — fulfilled units are the Fulfillments card's business and a unit the customer is
posting back is already spoken for. A DENY variant short of stock (a CONTINUE one oversells, as the
storefront would). An empty edit. Another store's order, which is "Order not found".

**Screens.** One route, no new navigation entry: the order page's More actions menu gains "Edit
items" (`orders: ["write"]`, not cancelled, not archived). The screen lists the current items with a
remove field capped at the removable units and a note saying where they go back, an "Add items"
button opening the shared draft-order picker — which took an optional `search` prop so this screen
can use its own `orders: ["write"]` action instead of the draft editor's — a reason field, a Notify
customer checkbox and a summary card driven by a debounced server preview through the same engine the
save uses. Save confirms in a dialog naming the money and the restock. Back on the order page: the
new totals, the "Added by an edit" marker on the lines an edit added, and one "Order edited" entry on
the timeline. `getOrderDetail` now carries each line's variant `inventoryItem.tracked`; the refund
screen's loader reads it from there instead of running its own second query. Nothing reads
per-location levels off the order page — the edit screen loads its own state, because it also needs
variants that are not on the order at all — so the order page does not pay for them.

**Notification.** `ORDER_EDITED` joins `NOTIFICATIONS` **and** `SENDABLE_KINDS` — `SendableKind` is
the type of `Prepared.kind`, `EmailKind`, the editor's zod enum and the Settings route's slug gate, so
half the addition compiles and the other half is invisible. Settings › Notifications lists it under
Order processing with an editable subject, an intro and an off switch; the email says what was added,
what was removed, and either what is still owed or what has gone back.

**Webhooks.** `order_edits/create` is emitted now (21 topics, up from 20) with what was added, what
was removed, both money figures and the `refundId` that carries the money's own event. The guarantee
that took design: **one `orders/updated` for the edit itself**, however many transactions it took.
The `once` dedupe key only lives as long as one transaction, so `recomputeOrder` gained
`suppressOrderUpdated` and `createRefund` an option that passes it through; the first two
transactions stay quiet and the last one emits. `refunds/create` is still emitted by the refund half —
a refund is its own event — and a status transition that deserves its own topic (`orders/paid`) is
never suppressed. The claim is about the edit, not about the order for all time: a card refund that
Stripe settles seconds later recomputes the order again and emits its own `orders/updated`, because
the money really did leave then. The count is asserted in an integration test (manual payments, so
nothing settles later) that subscribes to all three topics.

**Left out on purpose.** ~~Shipping lines (adding, removing, re-rating, or changing the delivery
method or pickup location: a `ShippingLine` carries tax lines, SHIPPING-class allocations and
`currentDiscountedPrice` the refund engine reads, and re-rating means running Appendix G against a
frozen address).~~ — **adding one is built since Phase 7 wave B, see Appendix W**: an edit may add a
single custom `ShippingLine` at a price the merchant types, with its own `TaxLine` rows at the
order's stored rates, moving both halves of every total it touches; an order carrying a SHIPPING-class
discount, a second shipping line or PICK_UP delivery refuses it and says why. The rest of that
sentence stands — removing a line through the edit screen (refunding shipping already covers it),
re-rating against Appendix G, and changing the delivery method or pickup location are all still out,
for the reasons it gives. Discounts — no code is re-evaluated, none is added or removed, and added units get
none. Price overrides and custom non-catalogue lines (that is what draft orders are for). Raising an
existing line's quantity in place. Editing fulfilled units, cancelled orders, or a line through a
CLOSED/CANCELLED fulfillment order. Charging the difference automatically — there are no vaulted
payment methods in this codebase, so an increase is collected with Mark as paid or by capturing an
open authorization. Choosing where removed units restock (they go back to the fulfillment order's own
location). Customer, email and address changes, staged-change `orderEditBegin`/`orderEditCommit`
APIs, and order editing in the Admin API — when that grows write endpoints, `editOrder` and
`previewOrderEdit` are the functions to expose.

**Known gaps and risks**
- An added item counts as a sale on the **order's** `processedAt`, not the edit's, because analytics
  sum `LineItem` rows per order. Editing an old order silently changes a closed reporting period;
  Shopify behaves the same way.
- An edit on an order paid partly by gift card raises the balance owed and never re-charges the card,
  and adding to an order with an open authorization can raise the balance above what `capturePayment`
  may take (it caps at `min(capturable, outstanding)`) — the difference is collected another way.
  Same shape as the gift-card gap in Appendix K.
- Adding to an order whose fulfillment orders are all CLOSED reopens it (`recomputeOrder` clears
  `closedAt`) and creates a new fulfillment order, which moves it back out of the Closed tab.
- Two rows for the same variant after an increase will look like a bug to anyone comparing with
  Shopify's merged line. The "Added by an edit" marker is the mitigation.
- ~~An attempt that dies between the transactions leaves the added items on the order with the edit
  unapplied and nothing on the timeline. Saving again from the same screen finishes it, because the
  screen still holds the id — but a merchant who navigates away first has no way back to that edit,
  and their next one adds the items again. A "resume this edit" affordance on the order page is the
  missing piece; the added lines are at least visible there in the meantime.~~ — built in Phase 6,
  see Appendix U: the order page carries an "Unfinished edit" banner describing the order as it
  stands, and `?edit=<id>` on the edit screen adopts that edit so saving writes only the half that
  is missing.
- ~~Analytics are not pinned by a test after an edit. Added lines carry `originalTotal`,
  `totalDiscount: 0` and their own `TaxLine` rows with `orderId`, so the SQL and `orderSumsOf` agree
  by construction — but that is reasoning, not coverage.~~ — coverage since Phase 7, see Appendix V:
  `tests/integration/analytics.test.ts` runs a real `editOrder` with one addition and one removal and
  re-runs the dashboard-vs-reference identities, plus a per-bucket delta check that the whole-range
  identities cannot see. The reporting-period quirk two bullets up is now pinned rather than only
  reasoned about, and the added line's tax delta is asserted explicitly — a tax line the added item
  never got would be invisible to the SQL *and* to the reference implementation, because both read
  `TaxLine` by `orderId`.

**Tests.** `tests/unit/commerce/order-edit.test.ts` (19) pins the engine: the removable window,
tax-exclusive and tax-inclusive added lines, gift cards and tax-exempt orders untaxed, market pricing,
the DENY/CONTINUE stock gate, removals that match `suggestRefund` exactly — including a second partial
removal of a discounted line, where cumulative proration must not drift — the refundable cap, the
two halves being non-zero at once, and the balance afterwards on a paid, an unpaid, a part-paid and a
goodwill-refunded order. `tests/integration/order-edit.test.ts` (25) runs it against
Postgres: the added line with its tax line and its stock, Mark as paid collecting exactly the
difference, market pricing, a pickup order's added line joining a PICK_UP fulfillment order, a fully
shipped order reopening on a fulfillment order of its own, `amountSpent`, the refund half with its
ledger row and untouched `fulfilledQuantity`, both halves in
one save, the replay, the guards (cancelled, archived, another store, DENY, empty, shipped since the
plan, a live return's units), the webhook counts and payload, the queued `ORDER_EDITED` email, and the
notification's own settings row and preview. Three of them are about the seams the reviewers went
for: the balance the screen promised against the balance the order ends up with, on an unpaid order
and on a paid one; both interrupted attempts, driven by a hook in front of `createRefund` that is off
unless a test arms it (a real shipment in the window, refused by the real guard, then a retry with
the same id that finishes the edit instead of adding the items twice; and a crash after the refund
committed, where the retry must not re-plan removals that have already been applied); and a second
location, where an added line stocked only at the other shelf gets a shipment of its own rather than
being refused, while one no location can supply still joins the open shipment. `tests/e2e/orders-edit.spec.ts` drives the screen on a
paid demo-store order: add a catalogue product, take one unit off, then — with the first save's answer
thrown away by the browser, which is exactly when the screen re-sends the same edit id — save again
and find one edit, one refund and one timeline entry. It asserts the new total, the money owed and
refunded, the stock both ways as a delta, that nothing shipped, and that Mark as paid collects the
added item to the cent and no further, then cancels the order it placed.

**Fixed in the cross-area review (2026-09-17).** Two defects, both of them the same promise broken — the number on screen was not the number that gets written.

**`removableUnits()` measured the wrong window.** It took a line's unshipped units as `currentQuantity − fulfilledQuantity`, and subtracted a return's units from `currentQuantity` a second time. Both terms go negative the moment a *shipped* unit of the line is refunded — which is exactly the state every settled return leaves behind — so Orders › Edit items reported 0 removable units for units that were unshipped and still sitting on an open fulfillment order, and refused the save with a reason that was false ("it has shipped or is on a return"). The refund screen's loader had already been corrected for this hazard, and this engine, built afterwards, kept the old formula. It is now `min(currentQuantity, openRemaining)` — literally the expression `createRefund` uses to decide the same thing — plus a returns term that counts only units a refund has not already taken off the line (`unitsHeldOnOrder`, Appendix P). `OrderEditLineState.fulfilledQuantity` is gone with it: nothing else read it, and a field nothing reads is what invites the next wrong formula.

**The preview knew nothing about a resume.** When the refund half is refused, transaction 1's added lines are already committed and the screen deliberately keeps the submission id and the whole draft — but `previewOrderEdit` re-planned that draft in full against an order that already carried those lines, so the summary card and the Save dialog named a total higher than the one a save writes ($15.00 higher in the reproduction), and any product the merchant added before retrying was written nowhere and counted nowhere, silently, under a success toast. `previewOrderEdit` now takes the submission id and takes the same `resuming` branch the service takes: it prices only the half a save would still write, and reports the half that is already written from the anchor row through `OrderEditPlan.resuming`, which the card, the confirmation dialog and a new banner say out loud ("… is already on this order: the first half of this edit saved"). The form re-runs the preview after a refusal, so those numbers refresh without the merchant touching anything. And `editOrder` no longer drops an addition a resumed request carries that the anchor does not: the added half is closed, so it names the item and refuses (`RESUME_ADDITIONS_LOCKED`) instead of saving less than the screen asked for.

Both are pinned in tests/integration/order-edit.test.ts — including a resumed save whose written totals are compared field by field with the resumed preview — and in tests/unit/commerce/order-edit.test.ts. The `order_edits/create` envelope is now held to the whole payload deny-list rather than one field of it, from tests/support/webhook-secrets.ts.

The order specs' copied helpers (`createOrder`, `id`, `sql`) moved to tests/support/order-spec.ts. Three of the five copies had grown the sold-out retry and two had not, so the same flake had been fixed three times and still bit the rest; there is one copy now, with the retry.

## Phase 5b — groundwork and build rules (2026-09-17)

Four more Phase 5 areas were designed against the code as it stood after the first five and reconciled together. Three are built — inventory transfers, product reviews, email campaigns — and **Stripe-based subscriptions is deferred**: with no Stripe keys in `.env` and a fake that models only payment intents, charges and refunds, what would ship is a scheduled generator of unpaid orders, and the one path that takes money unattended would stay a comment. It is also the only one of the four that rewrites load-bearing shared code (the hashed price snapshot, the `CartLine` unique index, `loadCheckoutContext`, `placeOrder`, `getProductByHandle`), so deferring it removes cross-area conflicts instead of creating them. When it is picked up, the selling-plan pricing engine and `nextBillingDate` are pure `src/lib/commerce` work that needs no keys, and off-session card charging waits for real test keys rather than a fake taught to agree with us.

What the three share landed first, in one commit:

- **One schema pass** added every model of all three areas — `InventoryTransfer`/`InventoryTransferLineItem`, `Review`, `Campaign`/`CampaignDelivery` — with both halves of every relation (`Store`, `Product`, `Customer`, `Order`, `Collection`, `CustomerSegment`, `InventoryItem`, and `Location`'s two *named* relations `TransferOrigin`/`TransferDestination`, which must be named on both sides), `Store.nextTransferNumber`, and `storeId` on every child model. Each design listed only the owning side of its relations; Prisma needs both, which is why this is one pass and not three. No area edits `prisma/schema.prisma` or writes a migration after this.
- **Enum *values* in one file** (`20260917090000_phase5b_enum_values`): `EventSubjectType.TRANSFER`, `NotificationKind.STAFF_NEW_REVIEW`, `JobType.CAMPAIGN_SEND`. Postgres refuses to use a value in the transaction that added it, and `migrate deploy` wraps each file in one; the rule says nothing about several values sharing a file, and `20260916130000_phase5_enum_values` is the precedent. Three separate one-line migrations would have raced on timestamps for nothing. The three tables migrations follow per area, each carrying its own `CREATE TYPE` and its own hand-written constraints. One of the three values has a second half in TypeScript: `JobType` is a hand-written union in `src/server/jobs/index.ts`, not the generated enum, so `CAMPAIGN_SEND` was added there in this same commit — the Postgres value alone does not let `enqueue()` or `registerJobHandler()` name it. `EventSubjectType` and `NotificationKind` come from the generated client and needed nothing.
- **Two constraints were corrected before they were written.** Review uniqueness is a partial unique index on `("productId", "customerId") WHERE "customerId" IS NOT NULL`, not the designed `(productId, lower(email))`: an email nobody proved stops nothing a bot does — it varies the address — while letting a stranger occupy, and probe, a real customer's slot, because the refusal answers "has this address reviewed this product?" for anything typed. Guest reviews are held by the rate limiter and by landing PENDING. And the campaign block CHECKs are **one-directional** (`"productId" IS NULL OR "block" = 'PRODUCT'`), with the segment CHECK dropped entirely: `ON DELETE SET NULL` performs an UPDATE that Postgres checks and CHECKs are not deferrable, so the designed two-directional pair would have aborted `deleteProducts`, `deleteCollections` and `deleteSegment` with a raw constraint error from files no area lists. The zod `superRefine` on the editor keeps the merchant-facing rule; a deleted product leaves a campaign body with no block, which is the behaviour the design already claimed.
- **`incoming` is not a term of on-hand**, and that rule now lives on `model InventoryLevel` as a `///` comment. It was in Appendix D and inside the `onHand` expression in `listInventoryRows` and nowhere else; transfers is the first writer of that column in this app's history, so the rule belongs where the columns are. `InventoryReason` in `src/server/modules/inventory/index.ts` was widened with `MOVEMENT_CREATED | MOVEMENT_UPDATED | MOVEMENT_RECEIVED | MOVEMENT_CANCELED` — all four have been in the Postgres enum since the init migration; only the TypeScript union blocked them.
- **`src/components/admin/nav.ts` and `src/server/modules/staff/activity-subjects.ts` were written once**, for all three areas: Products gains Transfers and Reviews; Marketing gains `resource: "customers"` and a Campaigns child; `ACTIVITY_SUBJECTS` gains the TRANSFER subject and `subjectPath` its case (the switch has no `default`, so omitting it is a typecheck failure — the only free guard here, since `subjectLabel` and `subjectResource` fall back silently); `STORE_ACTION_PATHS` gains `["campaign", "/marketing/campaigns"]`. The Phase 5 rule "no area edits these two files" becomes "no area edits them *after* groundwork". ~~`phaseFor.marketing = 5` stays in the `[...section]` catch-all: the real routes shadow `/marketing` and `/marketing/campaigns`, but an unrouted `/marketing/anything-else` still falls through, so the entry is the correct fallback label rather than dead code.~~ — false since Phase 7, see Appendix V: the `[...section]` catch-all and the other three placeholder routes are deleted, and an unrouted `/marketing/anything-else` is a real 404. One existing screen does change behaviour here, which is worth saying out loud: Marketing was the only top-level entry with no `resource`, so `adminNav.filter(allowed)` showed it to every staff member, and it is now hidden from one without ~~`customers:read`~~ — `marketing:read` since Phase 7 (Appendix V). The campaigns e2e asserts the new gating; no suite covered the old.
- **The queue rule both queue-driven designs broke**, written down beside `enqueue()` and generalised as `claimAndEnqueue()` in `src/server/jobs/scan.ts`: `enqueue()`'s uniqueKey upsert sets `attempts: 0`, a fresh `runAt` and `lastError: null` unconditionally, so a scan that re-arms the same key every drain resets the exponential backoff and the `maxAttempts` ceiling forever and the job can never reach FAILED. A scan must claim its unit of work with a status-guarded `updateMany` in the same transaction and enqueue only when `claimed.count`. `scheduleAbandonedCheckoutEmails` (`src/server/modules/checkout/maintenance.ts`) is the working precedent. A job that re-enqueues *itself* to continue is the same rule from the other side: write the batch down — advance the cursor, move the rows off PENDING — before arming the next one, or a crash replays it.
- **Cache tags**: ~~`tags.reviews(storeId)` and `tags.productReviews(productId)`, deliberately not folded into `tags.product()` so publishing a review does not expire the product catalogue read.~~ — **one tag since Phase 7 wave B, see Appendix W**: both storefront reads carry `tags.productReviews(productId)` alone and `invalidateReviews` expires only the products it is given, because the store-wide tag expired every product's cached review summary for a read that does not exist. `tags.reviews` stays in `src/server/cache.ts` as a reserved key passed to no `cacheTag`, and a source scan holds the reservation. The rest stands: neither tag is folded into `tags.product()`, so publishing a review does not expire the product catalogue read. Campaigns invalidate **nothing** — no `"use cache"` read under `src/app/(platform)` depends on a campaign — which is recorded here rather than left as a silence.
- **`anonKeyFromHeaders(headers, namespace = "anon")`** was extracted from `anonKey(request)`, which now delegates, so the existing `"anon:"` key string and its unit test are byte-for-byte unchanged and a Server Action (which has `Headers`, not a `Request`) can key the same hashed window under its own namespace. Namespacing matters because `/api/storefront/search` spends `anon:` at 600 a minute.
- **Picker props, once**: `ProductPicker` gains `availableLabel?: string` (default "Available") so a transfer can say "Available at Shop" and never imply store-wide stock; `ResourcePicker` gains `mode: "single"` — a radio list that still hands back an array of zero or one — **and the `search` prop it did not have**, without which single-select is useless to the area that asked for it: the dialog hard-called module-local actions gated on `discounts:write` and `products:read`, and a customers-gated campaign screen holds neither, so it would have had to reopen the file. The two `search` props are **not the same shape**, which is the thing to get right: `ProductPicker`'s takes and returns a **bare array** (its two actions do their own `requireStore()` and return raw rows, so a caller must not wrap one in `guarded()`), while `ResourcePicker`'s returns an **`ActionResult`** (its collection and customer actions run inside `guarded()`, and the dialog prints the `error` where the results would be). Both effects depend on the identity of `search`, so a caller that closes over anything memoizes it with `useCallback`.
- **Email signatures first**, so both areas write against the final shape: `EmailLayout` gains an optional `footer` node (every existing caller keeps today's reply-to line, which is the wrong sentence under bulk mail), and `SendEmailInput` gains optional `headers`, forwarded to Resend and nodemailer and written into `.data/mail/*.json` so an e2e can assert `List-Unsubscribe`. An existing caller's mail file is unchanged, because an absent `headers` is absent from the JSON.
- **Gating precedent, settled once** (what the Phase 5 review commit did for the return screens): a list page gates on `read`; a screen whose every action is a write gates on `write`; a per-area `_lib/access.ts` returning `{ canWrite }` appears only where one page mixes both and the UI must hide what a member cannot do. Transfers and reviews each waffled between a read-gated page and a write-only action set — pick one per screen and make the e2e assert what the mechanism actually does.
- **Permission vocabulary**: nothing is added to `src/server/permissions.ts` (the standing Phase 5 rule). Transfers and reviews ride on `products`, ~~campaigns on `customers` — **which means anyone who can edit customers can mail all of them**. A dedicated `marketing` statement is deferred because every existing custom `OrganizationRole` row would lack it and would have to be migrated~~ — built in Phase 7, see Appendix V: `marketing` is the ninth `STAFF_RESOURCES` entry, every campaign surface asks for it and nothing else, and the migration this line worried about is the groundwork commit's `DO` block, which grants `marketing` to every custom role that already held `customers:write`; it is said here rather than discovered later.
- **Appendix letters are reserved in build order**: R inventory transfers, S product reviews, T email campaigns. In practice each area appended its appendix to the end of this file (re-reading the tail first, appending only), and the lead moved each "after review" addendum under its own appendix afterwards — which is how M–Q were handled too. The Phase 5 roadmap line ("**Not built:** inventory transfers, product reviews, basic email campaigns and Stripe-based subscriptions") is edited **once, at the end of the wave**, leaving subscriptions named as not built with the keys reason. No Appendix I line needs striking: none of these three is on its left-out list (only "selling plans" is, which belongs to the deferred area).
- **Build order**: transfers and reviews in parallel (file-disjoint after this groundwork), then campaigns alone and last — it is the first real user of the claim-first job pattern, and the only one that writes customer consent, where a mistake reaches a person's inbox rather than a screen.

Three known gaps are written down here instead of being papered over:

- ~~**Campaign events are gated on the wrong resource.** They are STORE subjects, and every STORE subject maps to `settings` in `activity-subjects.ts`, so a customers-only member never sees their own campaign events in the activity log. Inventing a subject type for it costs another enum value and another migration for a log entry; the mismatch is accepted.~~ — closed in Phase 7, see Appendix V, and with no enum value: `subjectResource` maps the `campaign_*` STORE prefix to `marketing` through a one-entry `STORE_ACTION_RESOURCES` table, so the log stops offering a link the campaign page would redirect away from. The activity page's own `settings:["read"]` gate is unchanged — the fix is the link, not the page.
- **Test sends are budgeted twice.** The notification editor counts `NotificationDelivery` rows whose subject starts with `TEST_SUBJECT_PREFIX`; a campaign test send counts `CampaignDelivery` rows with `test = true`. They are different counters, so a merchant gets `TEST_SENDS_PER_MINUTE` (3) from each surface rather than 3 in total.
- **Consent has four write surfaces and only three will agree.** Campaigns owns the unsubscribe path and nothing else: the designed `updateCustomerProfile` refactor is struck, because that function already holds the customer row inside its own `db.$transaction` while `updateMarketingConsent` opens a second one and takes `SELECT … FOR UPDATE` on the same row — routing one through the other deadlocks. Checkout is struck too: it writes `emailMarketingState` inline in `src/server/modules/orders/core.ts` with no `Event` and no `customers/update` emit, in a file no area lists. The admin, the account page and the unsubscribe page agree; checkout does not.

## Appendix R — Phase 5 as built: inventory transfers

Stock moves between two of a store's own locations with a document that records what was sent and
what arrived. Products › Transfers: a list, `/products/transfers/new` (and `/{id}/edit` for a
draft), and `/products/transfers/{id}` with the actions legal from its status.

**Six statuses, not seven.** `DRAFT → PENDING → IN_TRANSIT → PARTIALLY_RECEIVED → COMPLETED`, plus
`CANCELLED`. "Received" is not a stored state: a receipt that accounts for every shipped unit closes
the transfer to COMPLETED in the same transaction and the page prints "4 of 4 received", so a fully
received transfer and a short one the merchant closed are told apart by the numbers rather than by
two terminal statuses that would behave identically. PENDING only freezes the lines — DRAFT is the
one editable state — and a merchant can ship straight from DRAFT or reopen a PENDING one.
`nextTransferStatus()` returns `null` rather than throwing, unlike the returns engine: that is one
fewer error class, and the service turns the null into a sentence that names the current status
("This transfer is in transit, so its items can't be changed").

**Stock moves at three moments, all through `moveInventory()`, all tagged `transfer:<id>`, one
`groupId` per action.**

| Moment | Movement | Reason |
|---|---|---|
| Ship | origin `available −q`, destination `incoming +q` | MOVEMENT_CREATED |
| Receive (accepted a, rejected r) | destination `incoming −(a+r)`, `available +a`, `damaged +r`, in one call | MOVEMENT_RECEIVED |
| Cancel in transit | destination `incoming −out`, origin `available +out` | MOVEMENT_CANCELED |
| Complete short | destination `incoming −out` | SHRINKAGE |

Origin on-hand falls at ship time because `available` is a term of on-hand; destination on-hand does
*not* rise, because `incoming` is deliberately not one (the `///` comment the groundwork put on
`model InventoryLevel`, Appendix D, and the `onHand` expression in `listInventoryRows`). Units on a
truck are a promise, never sellable — the e2e proves it from the buyer's side: after 4 of 10 ship,
the storefront refuses a cart of 7 with "Only 6 … available" and sells exactly 6.

Rejected units land in `damaged` rather than vanishing, so on-hand is conserved across the move and
the write-off stays visible. That is a deliberate deviation from Shopify, which drops rejects.
Cancelling a DRAFT or PENDING transfer moves nothing, because nothing moved. **Every terminal path
zeroes the outstanding `incoming`** — complete writes it off, cancel sends it home — because a leak
there is invisible to on-hand and so would never be noticed.

**The gate is at ship time, under `placeOrder`'s row lock.** Nothing is reserved while a transfer is
DRAFT or PENDING, so "5 available when I drafted it" is not a promise; the draft form says so with
an inline warning instead of refusing, because refusing at draft time would stop a merchant writing
down a transfer for stock that is about to arrive. `shipTransfer` takes the identical predicate and
ordering `placeOrder` takes (`SELECT 1 FROM "InventoryLevel" WHERE "storeId" = $1 AND
"inventoryItemId" = ANY($2::text[]) ORDER BY "inventoryItemId", "locationId" FOR UPDATE`, sorted
ids) — the third holder of that lock after `placeOrder` and `writeAdditions` in `orders/edit.ts`, and
any drift between the three is a bug.

Under that lock it re-reads **everything the draft was checked against**, not just availability: each
line's `inventoryItem.tracked` and both locations' `isActive`, because a merchant can untrack a
variant or deactivate a location in between and `moveInventory` checks neither — it would upsert a
level row at −q for an untracked item that `listInventoryRows` (which filters `tracked: true`) then
never shows. It also refuses an item with **no level row at the origin** rather than letting the
upsert create one at −q; the CHECK constraints only guard the transfer's own columns. The gate is
`available >= q` whatever the variant's `inventoryPolicy` says: CONTINUE governs overselling to a
buyer, not shipping stock the store does not hold. Every refusal names the item and the real number
and writes nothing — the whole transaction rolls back.

Unwinding is never blocked by a setting changed mid-flight: receiving and cancelling do **not**
require the destination to be active. `setLocationActive` still only refuses on `committed > 0`, so
a location holding `incoming` can be switched off with no warning; that is left as it was rather
than widened here, and the two integration cases pin that a stranded transfer can still be finished.

**Lines are chosen by variant, stored by inventory item.** `ProductPicker` hands back
`DraftPickerProduct` variants, whose `id` is a ProductVariant id and which carry no inventory item
id, and that shape is shared with the draft-order and order-edit screens. So
`createTransferInputSchema` takes `variantId` and the service resolves it — which is where it
belongs anyway: that lookup is scoped by `storeId` and is the first place a variant of another store
(simply not found, never a cross-store move) or an untracked one is refused. The picker is reused
through its `search` prop with `availableLabel="Available at Shop location"`, because "Available"
alone would imply store-wide stock; the closure over the origin is memoized with `useCallback`, or
the picker's effect would refetch on every render. Both props came from the groundwork, and the
search action returns a **bare array**, not an `ActionResult`.

**Gating**, following the precedent the Phase 5 review set: the list and the transfer page gate on
`products: ["read"]` — a warehouse worker should be able to look up what is on its way — and the
new/edit screens, whose every action is a write, gate on `products: ["write"]`. Because the transfer
page mixes both, it has the one thing that earns a `_lib/access.ts`: `transferPermissions(handle)`
returns `{ canWrite }` and `TransferActions` renders nothing without it. The e2e asserts that by
flipping the owner's `member.role` to the built-in `limited` and back. Every action re-checks the
permission on the server regardless.

Numbers come from `Store.nextTransferNumber` through the same `UPDATE … RETURNING` store-row lock
`allocateOrderNumber` uses, so they are gapless; names read `T1001`. Timeline entries are `Event`
rows with `subjectType: "TRANSFER"` and read as sentences — `Transfer T1001 created: 4 items from
Shop location to Warehouse`, `Marked as shipped: 4 items left Shop location`, `Received 4 items at
Warehouse (1 rejected)`, `Transfer T1001 completed with 2 items never received (written off as
shrinkage at Warehouse)` — and appear in Settings › Store activity log under Transfers. Every
`moveInventory` call passes `userId`, so the ledger names the actor the way `setAvailable` and every
order path do. The two confirmations that move stock say what they will do in words rather than
asking "are you sure": *"2 items never arrived. Completing writes them off as shrinkage at
Warehouse"*, *"2 items are still in transit. Cancelling puts them back at Shop location"*.

No webhook topic was added: `inventory_levels/update` already fires from inside `moveInventory` for
every movement, carrying the level's full column set and `referenceDocumentUri: "transfer:<id>"`, so
a receiver can already tell a transfer movement from an order's. A two-line shipment queues four
deliveries (two locations × two lines); a receipt queues one per line, because a receipt is one
movement at one location however many columns it touches. Nothing is added to the storefront, which
is the point of parking shipped units in `incoming`. Every mutation ends with
`invalidate(tags.products(storeId), ...productIds.map(tags.product))` then `kickJobs()` — one exit
for all of them, so a draft-only save expires the same tags for nothing rather than four exits that
drift apart.

Products › Inventory gained the **Incoming** column between Committed and Available.
`listInventoryRows` had always returned the field; nothing had ever written it until now.

Out of scope, and named so nobody assumes otherwise: carriers and tracking (no `trackingNumber`
column — `referenceName` is inert merchant text), purchase orders, suppliers and landed cost,
"from supplier" as an origin (it breaks the conservation invariant every guard here is written
against), transfer webhook topics, Admin API endpoints, multiple or partial shipments per transfer,
splitting and merging, editing after shipping, CSV, packing slips, attachments, tags, reserving
stock while a transfer is pending, routing orders to incoming stock, any email at all (transfers are
internal, so no `NotificationKind` was added), and a Transfers tab on the product page.

Tests: `tests/unit/commerce/transfers.test.ts` (the whole transition table, the auto-close rule,
outstanding arithmetic and totals), `tests/integration/transfers.test.ts` (25 cases against real
Postgres — ship, receive with rejects, the self-closing second receipt, both unwinds, the four
ship-time refusals, the creation guards including another store's location and variant, DRAFT-only
editing, unwinding after the destination is deactivated, numbering, the timeline reaching the
activity log, the picker's per-location availability, and the `inventory_levels/update` deliveries),
and `tests/e2e/inventory-transfers.spec.ts` on a store of its own: sign up, create the store, add a
second location through Settings › Locations, create a product with 10 units, draft 4 through the
picker (which shows 10 at the origin, not a store-wide number), watch a read-only member lose every
action, ship, read 6 available and 4 incoming on the Inventory page, get refused at 7 and buy 6 on
the storefront, receive 3 and reject 1, and assert the levels and ledger as deltas through psql.

**Known gap.** `setLocationActive` refuses to deactivate a location only when `committed > 0`; it
does not look at `incoming`, so a destination with units in transit can still be switched off with
no hint. Transfers deliberately keep working in that state (unwinding must never be blocked), so
this is a missing warning on the Locations screen rather than a broken invariant — and that screen
is not this area's file.

### Appendix R, after review

Four things the review found, and where they landed. (Appended here rather than edited into
Appendix R above, because this file is being appended to by more than one area at a time.)

**One lock, taken by all four stock movers.** Appendix R said `shipTransfer` was the third holder of
`placeOrder`'s ordered `InventoryLevel` lock; it was also the *only* transfer path that took it.
Receiving moved a level row per line in whatever order the receive panel had built `input.lines`,
and both unwinds walked `transfer.lineItems` in the title order `TRANSFER_INCLUDE` sorts them into
for the screens — so two receipts into the same destination for the same two SKUs, sent in opposite
orders, could take the two rows the other way round and wait on each other until Postgres killed one
with a 40P01 (`guarded()` converts only `UserError` and `AuthError`, so the staff member would have
seen "Something went wrong. Try again." and no receipt). The statement now lives in one place,
`lockStockRows()`, and ship, receive, complete and cancel all call it before anything moves; each
then walks its own lines in that same `inventoryItemId` order, because `moveInventory` upserts and a
row that does not exist yet is not a row the lock could take. `receiveTransferItems` also resolves
every `transferLineItemId` to one of this transfer's own lines *before* the lock rather than inside
the movement loop, which is the same guard read in one place instead of per iteration.

`tests/integration/transfers.test.ts` now pins it: two shipped transfers of the same two items are
received concurrently with their lines named in opposite orders, and both must complete with the
destination holding two of each and no `incoming` left. Without the pre-lock that case deadlocked on
three runs out of three, so the risk the spec named as this area's headline is now a caught bug
rather than a reasoned one.

**Editing a draft whose location was deactivated.** `/{id}/edit` loaded only active locations while
the selects' values came off the stored transfer, so a draft whose origin or destination had been
switched off since opened with a select the browser rendered blank — the real id still in React
state, the line table headed "Available at this location". The edit page now loads every location
and keeps the inactive ones that this transfer actually points at, labelled `Name (inactive)`;
saving one is still refused by name ("Warehouse isn't active, so stock can't arrive there"), which
is the right answer, but now after a screen that says what is wrong. `/new` is unchanged: a new
transfer may only be drawn between two active locations.

**Two tests that proved less than they read.** The e2e's read-only-member block asserted only that
*an* `h1` existed before checking the three write controls were absent — which a redirect to
`/store/{handle}?forbidden=1` would also satisfy, so tightening the transfer page to `write` would
have left the block green and empty. It is now anchored to the transfer's own name and Draft badge,
and to the transfers list still listing it, so it can only pass while a read-only member really is
looking at the page. And an integration case named "moves nothing when everything already arrived"
in fact shipped 2, received 1 and asserted `lost === 1`: a second copy of the case above it. It is
renamed to what it tests, with a comment recording that `completeTransfer` can never be reached with
nothing outstanding — `receiveTransferItems` closes the transfer itself on the last unit and an
empty shipment is refused — so the `outstanding === 0` skip inside `unwind()` exists to keep the
Complete dialog's wording honest, not because a caller can get there.

**Five gaps in coverage**, all now integration cases: shipping stock that was spent *after* the
draft was written (the refusal has to name what is really left, which the pre-existing "origin is
short" case never exercised because its variant never held enough); `reopenTransfer` against the
database — PENDING → DRAFT writes its event, moves nothing, makes the lines editable again and is
refused from IN_TRANSIT and from DRAFT; receiving with a `transferLineItemId` belonging to another
transfer of the same store, the cross-document guard on the one action that takes ids from the
browser; `transferAvailability` returning the *new* origin's numbers, 0 for an item not stocked
there, nothing for an untracked variant or another store's, and no number for this store's item at
another store's location; and `updateTransfer` against COMPLETED and CANCELLED, whose refusals the
DRAFT-only test had left unworded. The integration file is 30 cases now.

The `setLocationActive` gap at the end of Appendix R stands as written: that file is another area's.

### Appendix R, after the cross-area review

The first review looked at transfers against themselves. This one looked at them against everything
built before, and the headline claim above — "one lock, taken by all four stock movers" — turned out
to be true of the four transfer paths and of nothing else.

**The lock was never shared; it was copied.** `lockStockRows()` was module-private to
`transfers.ts`, and the only other holders of the ordered `InventoryLevel` statement were
`placeOrder` and `orders/edit.ts`, each with its own inline copy. The five older multi-row stock
movers took no lock at all and walked their level rows in whatever order the request named them:
`createFulfillment` (the browser's line order), `cancelFulfillment`, `createRefund` (twice, the
fulfillment-order walk and the restock of shipped units), `cancelOrder` and `receiveReturnItems`. So
a transfer shipping two SKUs out of a location and a fulfillment of the same two SKUs at the same
location could take the two rows in opposite orders, and Postgres killed one of them with a 40P01 —
which is not a `UserError`, so `guarded()` handed the staff member "Something went wrong. Try again."
and no explanation. Appendix R's own "any drift between the three is a bug" only ever covered three
of the eight places stock moves.

`lockStockRows` and its `byInventoryItemId` sort now live beside `moveInventory` in
`src/server/modules/inventory/index.ts`, exported, and all five older movers take the lock before
their first movement; `placeOrder` and `orders/edit.ts` call the same helper instead of their inline
copies, so the statement exists exactly once. Each of them also collects its movements while it walks its own rows and
applies them afterwards in `inventoryItemId` order, so the *other* half of the rule holds too — the
lock cannot take a level row that does not exist yet, and `moveInventory` upserts, so the walk has to
be sorted as well as guarded. Collecting rather than reordering the loops is deliberate: the order
fulfillment line items, refund line items and fulfillment-order updates are written in is unchanged,
and only the stock moves in a new order. `setAvailable` is *not* in this list and does not need to
be: it touches exactly one level row per transaction, so it can never be a party to a cycle.

`tests/integration/transfers.test.ts` pins it with the cross-area twin of the two-receipts case: two
tracked variants at one location, and for each of eight staggers (0–10 ms) a two-line order fulfilled
with its lines named in descending `inventoryItemId` order while a two-line transfer of the same
variants ships out of the same location. Both must succeed, and the stock is counted afterwards.
Removing the sorted movement pass makes it fail with `Code: 40P01, Message: deadlock detected` thrown
out of the transfer's own `lockStockRows`, which is exactly the reported failure. The file now
deletes its orders in `afterAll` as well, because a fulfillment order holds a location with
`ON DELETE RESTRICT` the same way a transfer does.

**The document and the ledger disagreed after both unwinds.** `unwind()` moves the stock and writes
its event but never touches `receivedQuantity` or `rejectedQuantity` — on purpose, because folding
written-off or returned-home units into either would claim they arrived. The consequence was that
`outstandingUnits()` stayed positive for ever on a COMPLETED or CANCELLED transfer, so the transfer
page kept printing an Outstanding column and the sentence "Outstanding units count as incoming at
{destination}" about a destination whose `incoming` the same transaction had just zeroed — and for a
cancelled transfer those units were home at the origin and sellable. `transferTotals()` now takes the
status and reports `outstanding: 0` for anything not in flight (the argument is optional, so the
pure-arithmetic unit tests are unchanged), the two service call sites pass it, and the page derives
its per-line figure through `transferIsInFlight` as well. The two unwind cases in the integration
file now assert `totals.outstanding === 0` beside the `incoming: 0` they already asserted, and that
the line rows still say what really arrived.

## Appendix S — Phase 5 as built: product reviews

A shopper writes a review on the product page; it lands **PENDING**; staff publish, hide, reply or
delete it in Products › Reviews; the storefront section and the product page's `aggregateRating`
follow. Everything rests on one sentence: **nothing a stranger types reaches the storefront before a
staff member clicks Publish.** That, not the rate limiter and not the honeypot, is the spam control.
The limiter and the honeypot protect the moderation queue and the `Review` table; the queue protects
the store.

### The model, and what it deliberately is not

`Review` (groundwork commit, `20260917090200_product_reviews`) is one row per review: rating 1–5,
optional title, body, the reviewer's display name and email, `PENDING | PUBLISHED | HIDDEN`, an
optional staff reply and an optional order link. Four hand-written constraints say what Prisma's
schema language cannot: the rating is between 1 and 5; `replyBody` and `repliedAt` are both set or
both null; `status = 'PUBLISHED'` **is** `publishedAt IS NOT NULL`, so hiding a review clears the
stamp; and the uniqueness index is partial on `("productId", "customerId") WHERE "customerId" IS NOT
NULL`.

That last one is the design's biggest correction, made in groundwork and built on here. The original
design keyed uniqueness on `(productId, lower(email))` and called it a spam control. It is not one: a
bot varies the address and the index never fires, while a stranger who types a real customer's
address occupies that customer's slot until staff delete the row — and the refusal message answers
"has this address reviewed this product?" for anything typed. **Uniqueness follows what is proven.**
A signed-in customer gets one review per product, and a second attempt is a `UserError` (~~"You've
already reviewed this product"~~ — since Phase 7 wave B it ends "You can edit or remove your review
in your account.", see Appendix W) rather than a P2002 escaping as a 500. Two guests typing the same
address both get a row, both PENDING, and staff see both.

Nothing is denormalized onto `Product`: the summary is one `groupBy` over published rows, so the
average cannot drift and no reconcile job is needed. The price is that collection cards and search
results cannot show stars — that would want aggregate columns, which is a schema decision worth
taking on its own.

### What a submission goes through

`submitProductReviewAction` (`src/storefront/review-actions.ts`) is the only place on the storefront
that writes a row for an anonymous visitor, and it runs four gates in this order:

1. **The two bot checks, before any query.** `looksAutomated()` catches a filled honeypot (the
   `website` input, hidden from sight *and* from screen readers, never autofilled) and a submission
   posted faster than `MIN_DWELL_MS` (1.5s) after the form mounted. Either one gets the same cheerful
   "Thanks — your review appears once the store has approved it." a real submission gets, and writes
   nothing: telling a bot which check caught it is telling it how to pass next time. They run first
   because they cost no query, so a script cannot make us spend the database on it. Both are weak by
   construction — a bot that renders the page and skips a hidden input passes both — and what it
   earns is a row in a queue nobody publishes.
2. **Two rate-limit windows**, 5 a minute per hashed address and 60 a minute per store, through
   `anonKeyFromHeaders(headers, "reviews:{storeId}")` and `consume()`. Deliberately **not** the API's
   `anon:` key: `/api/storefront/search` spends that at 600 a minute, so sharing it would let a
   shopper's typing eat the review budget or the reverse. Be honest about the ceiling: `anonKey`
   returns `"unknown"` for everyone unless `VERCEL` or `TRUSTED_PROXY_HEADERS` is set, so on a laptop
   and on any un-proxied deployment one noisy submitter spends the window for every visitor.
3. **The published product template must carry an enabled `product-reviews` section.** A store that
   does not show reviews does not collect them. This is also the honest answer to what the theme
   editor's preview does: the preview renders the *draft* on the platform host, so a form drawn from
   an unpublished draft is refused here; once the section is published, a submission from the preview
   is an ordinary guest review, exactly like one from the live store.
4. **The reviewer is whoever the session says.** `getStorefrontCustomer(storeId)` resolves the
   store's `Customer` row, and only on the store's own host — on the platform host and in `/s/{handle}`
   path mode it returns null, which is the right boundary. Nothing the form posts can make a review
   verified.

Then `submitReview()` refuses a product that is not ACTIVE-and-published in this store, derives
`verifiedPurchase`, inserts PENDING, writes the PRODUCT event and enqueues the staff email **inside
the same transaction as the row**, so a review that exists always has its notification armed and one
that rolled back never does. The action calls `kickJobs()` after the commit, so the email goes out
with the request rather than at the next cron tick.

### Verified purchase

`verifiedPurchaseOrderId(tx, storeId, productId, customerId)` takes a customer id the *session*
resolved and looks for a `LineItem` for that product on an order of theirs that is not cancelled and
whose `financialStatus` is not `PENDING` or `VOIDED`. The design left "should it require a paid
order?" open; it does now. `PENDING` is an unpaid manual or cash-on-delivery order, so without that
term anyone could place a COD order they never pay for and earn a badge saying they bought the thing.
`AUTHORIZED` upward counts, refunded included: the purchase happened, and returning something is a
fair thing to review. The `Order.id` is stored so the admin row can name it.

Expect the badge to be rarer than a merchant assumes: it needs customer accounts on, a code login on
the store's own host, and an order. A guest who types a buyer's address gets a review, never a badge.

### The storefront and the JSON-LD gate

The `product-reviews` theme section (`src/storefront/sections/review-sections.tsx`) renders the
summary (average to one decimal, star row, count, optional 5→1 bars), the most recent published
reviews with the store's reply, and the form. Its settings are heading, `reviews_to_show` (3–20,
default 5), `show_breakdown` and `show_form`. Both reads go through
`src/server/storefront/reviews.ts`: `"use cache"` + `cacheLife("hours")` +
~~`cacheTag(tags.reviews(storeId), tags.productReviews(productId))`~~ `cacheTag(tags.productReviews(productId))`
since Phase 7 wave B (Appendix W — the store-wide tag is now reserved and passed to no `cacheTag`), so
the section is as static as the rest of the product page and moderating a review is what expires it. Nothing in the section touches
`cookies()` or `headers()` — which is also why a signed-in visitor's name is not pre-filled.

The product page gains `aggregateRating` **only** when the published PRODUCT template really contains
an enabled reviews section *and* something is published in it. A rating Google is told about is a
rating the page shows. Both reads it needs are cached and tagged, so the page stays exactly as static
as it was.

`DEFAULT_TEMPLATES.PRODUCT` now carries the section, so every store created from here on has it. Be
precise about what that changes: `loadPublishedTheme` only falls back to the defaults for a template
it has **no stored row for**, and `installDefaultTheme` writes a row for every template at store
creation — so existing databases are untouched and an older store's merchant adds the section in the
theme editor. A fresh `pnpm db:reset`, on the other hand, gives the seeded demo store a public review
form on its product pages; the storefront specs that visit demo product pages (phase1-catalog,
checkout-flows, checkout-manual, gift-cards-admin, orders-drafts, exclusive-customer-accounts,
settings-markets) are the ones to re-run after a reset.

### The admin

Products › Reviews is a read-gated list (`products: ["read"]`) with write-gated actions, which is the
precedent the Phase 5 review commit set: a list page gates on read, and each of Publish, Hide, Reply
and Delete re-checks `products: ["write"]` on the server, whatever the page chose to draw. A member
with read alone sees the reviews and no buttons. Tabs (All / Pending / Published / Hidden with their
counts), search and the `?product=` filter are plain links and a GET form; only the four row actions
ship JavaScript. Pending is the default tab when anything is waiting, because that is the only state
that needs a person. There is no review detail route — the row *is* the detail — and there is
deliberately no way to edit what a customer wrote: staff publish, hide, reply and delete.

Each write appends a PRODUCT `Event` (`review_published`, `review_hidden`, `review_replied`,
`review_deleted`) attributed to the staff member, and `subjectType: "PRODUCT"` with
`subjectId: productId` already routes to `/products/{id}`, so `activity-subjects.ts` needed nothing.

### The staff email

`STAFF_NEW_REVIEW` is wired the way `ORDER_EDITED` was: a `NotificationInfo` in `catalog.ts` (group
"staff", `sent: true`, control "toggle", `product_title` and `review_rating` placeholders), the kind
in `SENDABLE_KINDS` — which is what gives it an editor at
`/settings/notifications/staff-new-review` and gets its placeholders validated by `draftErrors()` for
free — a `prepare()` case, a sample for the preview and test send, and `StaffNewReviewEmail` in
`src/emails/templates.tsx`. It goes to `readCheckoutSettings(...).staffNotificationEmails`, falling
back to the store's own address exactly as `STAFF_NEW_ORDER` does. No `timelineLabel`: a review is
not about an order, so there is no order timeline to write to.

### Known gaps, said out loud

- ~~**The submission event shows as a System event.** It is written with `attributeToApp: true` and
  `appTitle: "Online Store"`, which is where the schema keeps "an app did this" — but
  `listActivity()` selects only `userId` and maps a null one to the system bucket, so the activity
  log says "System" until that query and its row renderer learn the two columns. `activity.ts` is not
  this area's file; the data is right and the label is pending.~~ — closed in Phase 6, see Appendix
  U: `listActivity()` selects both columns, the column is headed "Made by", and the row prints
  "Online Store" with an "App" tag.
- **One email per stored review.** A burst of spam that gets past the limiter is a burst of email.
  Settings › Notifications can turn `STAFF_NEW_REVIEW` off, and that is the only control; digesting
  and throttling are not built.
- ~~**`Review.email` is personal data with no retention rule.** It is stored in full, shown only in the
  admin, and deleting the review is the only way to remove it. Deleting a customer sets
  `Review.customerId` to null and leaves the row, with its email, in place.~~ — closed in Phase 6,
  see Appendix U: `redactCustomer()` nulls `Review.email` and renames the author to "Deleted
  customer", matching on `customerId` **or** `lower(email)` in raw SQL so a review left while signed
  out — the row the SET NULL foreign key cannot reach — is covered too. The rating, title and body
  are kept. `Review.email` is nullable from this wave's groundwork.
- **A customer cannot revise their own review.** One per product is enforced in the database; the
  escape is staff deleting the old row. Editing your own review, and a "my reviews" area, are not
  built.
- **Publishing expires the whole store's review tag** as well as the product's, so a store that
  publishes constantly re-renders more than the one page that changed.
- **Template suffixes are not covered by the JSON-LD gate.** `loadPublishedTheme` reads only suffix
  `""` templates, so a product on a suffixed template is judged by the default template's sections.
- **Deleting a review is irreversible** behind one confirm dialog — the same trade the API's DELETE
  endpoints made.

### Out of scope

Photos and video on a review and any upload path; review-request emails after a purchase (the one
honest way to verify a guest buyer, via a signed per-order-line token); imports and exports from
other review apps; helpful votes, sorting and filtering by rating, and paging past
`reviews_to_show`; stars on product cards, in collections and in search (it would want denormalized
aggregates); automatic publishing, profanity or AI moderation, block lists; webhook topics and
Admin/Storefront API endpoints for reviews; per-variant reviews and review metafields; CAPTCHA or any
third-party bot service.

### Tests

`tests/unit/commerce/reviews.test.ts` covers the arithmetic (`averageRating` rounding and the
count-0 → null case, `ratingBreakdown` percentages that always total 100 with the leftover point
going to the largest share, `starFill` on halves), both bot checks including the `MIN_DWELL_MS`
boundary and a missing dwell time, the theme gate (absent, present, disabled, not in `order`), and
every branch of the schemas. `tests/integration/reviews.test.ts` runs against real Postgres: a
submission lands PENDING and is invisible to `publishedReviewsFor`/`reviewSummaryFor`; the event is
`attributeToApp` with `appTitle: "Online Store"`; the `SEND_EMAIL` job is armed with its uniqueKey
inside the transaction, and a refused submission queues nothing; another store's product, a DRAFT
product and an unpublished one are all refused; a second review from the same customer is a
`UserError` while two guests sharing a typed address both get a row; `verifiedPurchase` follows a paid
order and not a cancelled, unpaid or wrong-product one; publish/hide move the summary and the CHECK
on `publishedAt` holds; reply sets and clears both columns; the list's tabs, counts, search, product
filter and paging stay inside one store; and the queue actually renders and delivers the staff email
to `.data/mail`. `tests/e2e/product-reviews.spec.ts` walks the done-when on the demo store — add the
section in the theme editor, a honeypot submission that stores nothing, a real one that says it is
waiting while the page and its JSON-LD stay unchanged, Publish, the review and `aggregateRating`
appearing together, a reply, Hide taking both away, the staff email in `.data/mail` — and puts the
demo store's product template back through the editor at the end.

### Appendix S, after review

The review pass found one thing that would have made the e2e spec unrunnable and one that made it a
bad neighbour, and both had the same root: the spec was written against the shared demo store.

**The spec now runs against a store of its own** (`tests/e2e/product-reviews.spec.ts`), signed up and
created through the UI like `domains-admin.spec.ts`, with one product created in the admin. This is
what the design asked for in the first place, and it is free now that `DEFAULT_TEMPLATES.PRODUCT`
carries the section: a store created today already draws reviews, so no theme has to be edited and
nothing has to be put back.

Two failures go away with it. The first was a trap the old spec could not climb out of: its `afterAll`
restored the demo store with raw SQL — templates, `Review` rows, `Event` rows — and raw SQL runs no
`invalidate()`. Both storefront reads are `cacheLife("hours")`, so a run that failed after publishing
left the shared demo product page advertising an `aggregateRating` for a review that no longer
existed, and the spec's own opening assertion ("the page advertises no rating") then failed for an
hour — the only way out was an app-side write. The second was that the old spec and
`theme-editor.spec.ts` both mutated the demo store's MAIN theme and both nulled `draftJson` for every
template of it, and `workers: 2` will happily run them at once; a comment cannot keep two workers
apart. Verified: the two files now pass together in one run at `--workers=2`, and after a run the
demo store's PRODUCT template is still `["main", "recommendations"]` with no `Review` rows anywhere.
A failed run leaves at most one throwaway store, which the next run neither sees nor shares a cache
with.

The spec gained two assertions while it was being rewritten: the published page carries the review
and **never the address the reviewer typed**, and unticking "Let visitors write a review" in the theme
editor takes the form off the page while the section keeps showing what is published.

**The form gate is now the form, not the section.** `templateShowsReviews()` still answers "does this
page show ratings?" — which is what the JSON-LD gate needs — and a new `templateTakesReviews()`
answers "does this page offer the form?", which is what `submitProductReviewAction` needs: the same
enabled-section test plus the section's own `show_form` setting. A crafted call can now reach no
further than the page a visitor is shown. The action also refuses a store that is still behind its
password curtain (`isLocked`), which `resolveStorefront` enforces for every storefront page and which
this action, the one storefront write that does not go through it, was skipping — worth having now
that every new store ships with the section published on day one, including one that has never
launched. A visitor who typed the password carries the unlock cookie and is unaffected.

**Correction to a known gap.** The first version of this appendix said existing databases are
untouched and named the specs to re-run "after a `pnpm db:reset`". The first half is right — a stored
template is never rewritten — but the boundary was wrong: `installDefaultTheme` runs on **every store
creation**, so every store created from now on carries the section, including the ones the e2e suite
creates during a run. Of those, only `settings-markets.spec.ts` renders its own store's product page;
it passes. A `db:reset` is what extends the change to the seeded demo store, and that is when the
specs named in Appendix S are worth re-running.

**Smaller things.** `getReviewForEmail()` is gone: nothing called it (the `STAFF_NEW_REVIEW`
`prepare()` case does its own query), and it was the one function in the module that took no
`storeId`, contradicting the module's own docblock. And the storefront star row no longer emits a
`<linearGradient id="star-half">` per star — a page with several half-rated reviews repeated the same
id, which `url(#…)` resolves to whichever came first. The gradient is defined once per section, and
both it and the section's heading id are keyed to the section instance, so two reviews sections on
one page name four different ids. It paints with `var(--sf-accent)` rather than `currentColor`,
because it is now defined outside the star that uses it.

**Coverage added**, in the words of what it pins: a published review's shape carries no `email` and
the address appears nowhere in it, while the admin row still shows it; a moderate/delete batch mixing
this store's ids with another store's touches only this store's and reports a count of what changed,
never of what was asked for; and `templateTakesReviews` across absent, disabled, unticked and
never-stored settings.

**Still not tested, deliberately.** `submitProductReviewAction` itself has no test of its own: its
two `consume()` windows and its `NOT_COLLECTING` refusal want a Next request scope (`headers()`,
`cookies()`), which is a test harness this repo does not have — the gate's logic is unit-tested and
its effect is now visible in the e2e (no form drawn), but a crafted POST is not exercised. Nor is
there a test that the four admin actions refuse a member with `products:read` and not `write`;
`staff-permissions.spec.ts` is the precedent and the shape of that test is known, it is simply
another store, another invite and another minute of e2e for a `requireStore` call that reads exactly
like its three neighbours. Both are listed here rather than left to be rediscovered.

### Appendix S, after the cross-area review

**A deleted review burned the queue.** The `STAFF_NEW_REVIEW` job is armed inside the review's own
transaction, and staff may delete a PENDING review at any moment — clearing spam out of the
moderation queue is the ordinary way to get there. `prepare()` looked the review up with
`findUniqueOrThrow`, which is not a `UserError` and not usefully retryable, so the queue spent all
eight attempts across four hours of backoff and landed FAILED for an email that had nobody to be
about. Campaigns already guards the identical collision (`send.ts`: `if (!campaign) return;`), and
now so does this: `prepare()` returns `null` when its subject is gone and `sendNotification()`
returns `null` rather than dispatching. `DRAFT_ORDER_INVOICE` got the same treatment in the same
pass, because `deleteDraftOrders` can remove a draft after its invoice job is armed and the exposure
was word for word the same. The other subjects keep `findUniqueOrThrow`: an order, a cart or a gift
card that vanishes under a job is a real inconsistency and should be loud. Pinned in
`tests/integration/reviews.test.ts`: submit, delete, drain, and the job is SUCCEEDED at one attempt
with no `NotificationDelivery` row at all.

**The review form let its caller choose the bucket it was counted in.**
`submitProductReviewAction` takes the store id as a Server Action argument and interpolated it into
*both* rate-limit keys before anything proved the store existed. Varying the id gave a fresh window
every request — so neither limiter could ever fire — while leaving two attacker-named rows in
`ApiRateWindow` (whose primary key is the string) and filling the `"use cache"` theme read with a key
of the caller's invention; a forged id then reached `storefrontLock`'s `findUniqueOrThrow` and came
back as an unhandled 500. It was the only `consume()` call site in the repo whose key was not derived
server-side or from a verified token. Now the address window is spent first under a fixed `reviews`
namespace with **no part of the request in its key**, the store is resolved through `knownStoreId()`
(one indexed lookup) and a store that names nothing is answered with the same `NOT_COLLECTING` a
store that is not collecting gets, and only then is the per-store window spent and the theme read.
The address window is therefore now five a minute per address across the deployment rather than per
store, which is the honest reading of it. `storeForRequestHost()` is *not* the fix here, tempting as
it looks: it returns null on the platform host and in `/s/{handle}` path mode, which is how the dev
server and the whole e2e suite serve the storefront.

**The integration file leaked a row on every failed run.** Its moderation test created a standalone
`user` outside the store fixture and deleted it as the last statement of the test body, so any
failure above it leaked one; two were sitting in the database when the review started. The actor is
made once in `beforeAll` and deleted in `afterAll` now, the way `api-tokens.test.ts` has always done
it, and the two orphans are gone.

## Appendix T — Phase 5 as built: email campaigns

A merchant writes one email in Marketing › Campaigns, previews it, mails a test to themselves, and
sends it or schedules it. Every customer whose `emailMarketingState` is `SUBSCRIBED` receives one
copy, nobody else receives any, and every copy carries a link that turns their consent off with no
login. Everything rests on one sentence: **the consent filter is ANDed last and unconditionally.**

```
{ emailMarketingState: "SUBSCRIBED", email: { not: null } }
```

A segment is a query a merchant wrote and can say anything, including things that would widen the
audience. Putting consent outside it means no segment, however written, can ever reach somebody who
did not subscribe. `PENDING` is deliberately never mailed, even though `acceptsEmailMarketing()` in
the customer-accounts module counts it as consent for the account checkbox: that helper answers "did
they say yes", a campaign asks "may I send bulk mail to this address", and only a confirmed
`SUBSCRIBED` does. Nothing in this area moves a customer *into* `SUBSCRIBED`.

### The models, and what they hold

`Campaign` and `CampaignDelivery` landed in the groundwork commit (`20260917090300_email_campaigns`),
mirroring the `WebhookSubscription`/`WebhookDelivery` pair Appendix M established. Nothing was added
to `NotificationKind` or `NotificationDelivery`: the notification catalogue is a fixed vocabulary of
transactional kinds a merchant customises once per store, while a campaign's text is written per
campaign and its log needs a per-recipient unique key on a table every other email writes to.

`@@unique([campaignId, customerId])` is the idempotency key of the whole send. Postgres treats NULLs
as distinct, so test sends (`customerId` null, `test = true`) never collide, while a real recipient
is materialised at most once and a replayed batch re-inserts nothing.

The two block CHECK constraints are **one-directional** — `"productId" IS NULL OR "block" =
'PRODUCT'` — and there is no constraint pairing `audience = SEGMENT` with a `segmentId`. The design
asked for the symmetric versions; they are incompatible with the `ON DELETE SET NULL` relations in
the same design, because Postgres performs a SET NULL as an UPDATE it then checks and CHECKs are not
deferrable, so deleting a featured product would have aborted `deleteProducts` with a raw constraint
error. The merchant-facing rule lives in `campaignDraftSchema`'s `superRefine` instead, and the
service nulls the id the block does not use before it writes. What a deleted product actually leaves
behind is a campaign whose body has no block — which was the design's own stated behaviour.

`audienceSize` does double duty: it is the total *and* the "materialisation finished" marker. While
it is null the keyset walk over `Customer.id` is still going and the only honest total is "not known
yet", which is why the list says "3 sent" rather than "3 of ?" until the walk ends.

### Sending: one batch per job, claim first

`CAMPAIGN_SEND` runs one batch and re-arms itself while work remains. Five rules, each of which the
design review caught first:

1. **The retry budget belongs to one batch.** `enqueue()`'s uniqueKey upsert sets `attempts: 0` and
   `lastError: null` unconditionally, so a job that re-armed itself *before* doing its work would
   reset its own backoff for ever and never reach FAILED. The re-enqueue is therefore the last
   statement of a successful run: the batch that finished is the claim, and it is on disk before the
   next job is armed. This is the rule `src/server/jobs/scan.ts` states and campaigns is its first
   user.
2. **Every delivery is claimed out of PENDING *before* the transport sees it.** Materialisation is
   idempotent (`skipDuplicates` plus the unique index), but that dedupes rows, not sends. The first
   build spent its status-guarded `updateMany` *after* `sendEmail()` returned, which made it a
   bookkeeping guard rather than a send guard: two runs of one batch read the same PENDING page and
   both mailed it, while the log and the three counts still read "one each". A review probe caught
   it — twenty messages on disk for ten addresses, ten delivery rows, all SENT. Two runs is not
   exotic: `recoverStale()` (`src/server/jobs/index.ts`) returns any job RUNNING for more than ten
   minutes to PENDING without knowing whether it crashed or is merely slow, so a throttled transport
   is enough. So the claim is now the write that *finishes* the row and the send follows it; a
   second worker's `updateMany` matches nothing and steps over the recipient. The three counts are
   recomputed from the log with a `groupBy` rather than incremented, so a retry cannot double-count
   either, and a cancel that lands mid-flight can no longer record a delivered email as CANCELLED —
   the row was already SENT before the cancel could reach it.
3. **Delivery is at-most-once.** The row says SENT before the transport accepts it, so a crash in
   that window leaves a recipient unmailed with a row that claims otherwise. That is the side of the
   trade to be on: the other side re-mails a whole in-flight batch every time a slow run is recovered
   as stale, invisibly. A send that *fails* is walked back to FAILED by id, so only a crash in that
   window can lose one. The unique index dedupes materialisation, not sends; this sentence is the
   whole of the caveat.
3b. **A run stops well before it looks crashed.** `SEND_BUDGET_MS` (three minutes) is a fraction of
   `recoverStale()`'s ten: a run that reaches it stops, writes down what it did and lets the next job
   take the remainder, so no batch is still sending when the queue gives up on it. Twenty emails a
   batch against a transport taking thirty seconds each would otherwise sit exactly on that line.
4. **Consent is re-read immediately before each send.** A customer who unsubscribed after being
   queued comes out SKIPPED with the reason on the log, never SENT. There is no guard the other way:
   somebody who subscribes mid-send is picked up if the cursor has not passed their id and missed if
   it has. Who received a campaign is the delivery log, and only the delivery log.
5. **Cancel lands within one email.** The campaign's status is re-read between recipients, so
   cancelling stops the *next* one; an email already handed to the transport cannot be recalled, and
   the report screen says exactly that rather than implying otherwise.

A campaign that cannot finish ends terminally rather than sitting in SENDING behind a FAILED job: a
segment deleted mid-send abandons at once (retrying will not make it compile), and a batch that
burns the job's last attempt abandons too. `CampaignStatus` has no FAILED value and this area added
no migration, so the terminal state is CANCELLED with the reason on the remaining delivery rows and a
`campaign_send_failed` event. A job whose campaign row is gone — `deleteCampaign` allows DRAFT and
CANCELLED while a PENDING job may still exist under its key — returns quietly instead of throwing
and burning all eight attempts.

**Scheduling** writes `status = SCHEDULED` and `scheduledAt` and enqueues nothing. `scanDueCampaigns()`
in `/api/cron/jobs` claims each due campaign with a status-guarded `SCHEDULED → SENDING` updateMany
and arms the job in the same transaction, which is the claim-first rule again and is what stops a
rescheduled campaign resetting a running job's retry budget. It also runs `assertSendable()` again,
right before the claim, because a SCHEDULED campaign stays editable — that is the point of scheduling
one — so the check `scheduleCampaign()` ran says nothing about the body, audience or featured block
it holds when its moment comes. Without it a body emptied after scheduling went out as a blank email,
since this is the only path a scheduled send takes. A campaign that now refuses is abandoned with the
reason on the activity log (it will refuse identically in ten minutes); anything else that throws —
a database blip during the scan — leaves it SCHEDULED for the next drain rather than throwing away a
send over a transient failure. `assertSendable` lives in `campaigns/sendable.ts` for that reason:
`send.ts` reaches it without importing `index.ts`, which imports `send.ts`. `scheduledAt` is naive UTC like every
other DateTime here, so the comparison happens in JS against `new Date()`, never in SQL against a
bare `now()`. The cron runs every ten minutes, so a campaign scheduled for 09:00 goes out somewhere
in 09:00–09:10, and the Schedule dialog says so.

### Unsubscribe

Every campaign email carries `.../unsubscribe/{token}` in its footer and the same URL in a
`List-Unsubscribe` header. The token is `v1~<base64url(storeId:customerId:campaignId)>~<HMAC-SHA256>`
under a key derived from `CAMPAIGN_SECRET || BETTER_AUTH_SECRET` (documented in `.env.example`), with
a constant-time compare, in the shape of `src/server/modules/webhooks/secret.ts`.

Two details are load-bearing. **The separator is a tilde, not a dot**: `src/proxy.ts` excludes any
path ending in `.<word>` from the storefront rewrite, so a dotted token made the URL look like a
static file and the page 404'd — a unit test pins that the token contains no dot. And **the token
never expires**, because an unsubscribe link has to work for as long as the email exists; it is a
bearer capability like the order-status token before it, which is the trade every marketing platform
makes since requiring a login to unsubscribe is worse. It reads nothing and reaches exactly one
write. Rotating the secret invalidates every live link, which is why `.env.example` says to pin it.

The page resolves the storefront with `allowLocked: true`, the escape the password page itself takes:
a store that has closed its storefront must still honour an unsubscribe, and the page renders nothing
of the catalogue. A token that does not verify, one minted for another store, and one naming a
customer who is gone are all the same 404, so a guess never reveals whether it named somebody.

**It does not act on page load.** Mail scanners, corporate link rewriters and clients that prefetch
follow every URL in an email; a GET that flipped consent would quietly unsubscribe people who never
clicked. So the page asks, and the answer is a Server Action carrying only the token — no session, no
customer id from the browser. `List-Unsubscribe-Post` is deliberately **not** sent for the same
reason: one-click promises an endpoint that unsubscribes without asking, and this page asks.
Confirming calls `updateMarketingConsent()`, which locks the customer row, writes the
`email_marketing_consent` entry naming the campaign and emits `customers/update`. Resubscribe walks
the same path back as `SUBSCRIBED` / `SINGLE_OPT_IN`.

One more landmine, next to the tilde: **the actions file holds no higher-order helper.** A "use
server" module compiles every function in it through the server-actions transform, and a non-exported
helper that took the apply function as a callback made Turbopack panic outright ("Panic in async
function", a 500 on the page and nothing else). The shared helper takes the claim and returns a
boolean instead; each action does its own write.

The action spends **two** rate windows, not one, both under the `campaign:` namespace rather than the
shared `anon:` one. A token that does not verify is the guessing case and spends a tight window (20 a
minute) shared across the deployment; a token that verifies belongs to a real reader and spends a
generous one (120 a minute) keyed to *that store*, the way `review-actions.ts` keys its own. One
window could not do both jobs: off Vercel, `anonKeyFromHeaders` hashes every caller to "unknown"
(nothing in front is trusted to rewrite forwarding headers), so a single tight global bucket meant one
busy store's readers could spend the whole deployment's allowance and a customer clicking Unsubscribe
would be told to come back in a minute. That is the one page that has to work.

### Admin

~~Marketing › Campaigns is gated on `customers:read` to view and `customers:write` to change. A
campaign's audience, its recipient list and its unsubscribes are all customer data, so someone who
cannot open the Customers screen should not be able to mail everyone on it.~~ — **stale since Phase 7,
see Appendix V**: every campaign surface is gated on `marketing` and nothing else, `marketing:read`
to view and `marketing:write` to change, with no `customers` rider anywhere. The editor reuses the
Pages `RichTextEditor` (sanitised by the same `sanitizeRichText` on save), the discounts
`ResourcePicker` in the single-select mode groundwork added — with campaign-owned search actions
under ~~`customers:write`~~ `marketing:write`, because the picker's own actions are gated on
`discounts:write` and `products:read` — and the `EmailPreview` panel lifted out of the notification editor, so both editors
render the same sandboxed-iframe preview of the real template with sample data.

Send now and Schedule refuse a dirty form rather than silently sending what was last saved, and both
refuse with the reason spelled out when the subject or body is empty, the audience reaches nobody,
the saved segment no longer compiles, or the featured product or collection is no longer published. A
store behind its password page gets a warning, not a refusal: testing a closed store is a real thing
to want.

Three details the review corrected, each one a promise the screen was making and not keeping:

- **The preview and the test send show what would be stored.** Both are handed an unsaved draft,
  while the body that reaches a customer has been through `sanitizeRichText()` on the way into the
  database — so without sanitising on those two paths as well, a merchant previewed (and mailed
  themselves) markup the campaign would never carry, and a test email left the system with raw
  `<script>` and `<iframe>` in it. Same function as the write path, so "the preview is the email"
  holds by construction.
- **The Schedule dialog means the zone it names.** It says times are in the store's zone, and
  `new Date("2026-03-10T09:00")` reads them in the *browser's*: a merchant in London scheduling a New
  York store's campaign for 09:00 sent it at 04:00 their time, while the confirmation banner —
  rendered in the store's zone — read back a time nobody typed. `zonedInputToIso` /
  `isoToZonedInput` in `src/lib/dates.ts` do the conversion (two passes, so summer time is the zone's
  own), and the banner now names the zone it is written in. The discounts form makes the opposite
  promise ("times are in your time zone") and is right to parse it the other way.
- **"Cancel schedule" is not a cancellation.** It was `cancelCampaign()`, which is terminal: a
  merchant who only wanted a different date was left with a campaign that could never be sent, only
  deleted. It is now `unscheduleCampaign()` — SCHEDULED back to DRAFT, `scheduledAt` cleared, its own
  `campaign_unscheduled` event — and Cancel sending on the report is still the terminal one.

The report's numbers are counted, not derived from the rows it shows: PENDING deliveries sort to the
end of the log (they have no `sentAt`), so a campaign with more recipients than the log's 500 would
have reported "0 still queued" in the middle of sending. The log says when it is showing only its
first page.

**Nothing is cached.** No `"use cache"` read anywhere under `src/app/(platform)` depends on a
campaign and the storefront never reads one, so no campaign write invalidates a tag. Said here
because the convention is explicit enough that silence would look like an oversight.

### Known gaps, in the words of what they are

- ~~**Checkout does not write consent the way the other three surfaces do.** The admin's consent
  control, the customer's account page and this unsubscribe page all go through
  `updateMarketingConsent()` and all appear on the customer's timeline. Checkout still writes
  `emailMarketingState: "SUBSCRIBED"` inline in `findOrCreateCustomer` (`orders/core.ts`) with no
  Event and no `customers/update`. Out of this area's scope by the wave's reconcile decision; the fix
  is a single call site, and the sentence "all four agree" is not yet true.~~ — closed in Phase 6,
  see Appendix U. All four surfaces now go through `src/server/modules/customers/consent.ts`, which
  runs inside the caller's transaction, writes the timeline entry and queues `customers/update`.
- ~~**`updateCustomerProfile()` was not refactored onto the shared helper.** The design asked for it;
  as written it deadlocks, because the profile write already holds the customer row inside its own
  `db.$transaction` while `updateMarketingConsent` opens a second one and takes `SELECT … FOR UPDATE`
  on the same row. Doing it properly means either splitting the profile save into two transactions
  (costing it its atomicity) or giving `updateMarketingConsent` an optional `tx`. Deferred, on
  purpose, rather than attempted at the end of a wave. The account page therefore still writes the
  Event without the webhook.~~ — closed in Phase 6 by the same module, which takes the caller's `tx`
  rather than opening one of its own: the deadlock the paragraph describes is what forced that
  signature. The account page now queues `customers/update` as well as writing the Event.
- **The test-send budget is doubled.** The campaign test send counts `CampaignDelivery` rows with
  `test = true`; the notification editor counts `NotificationDelivery` rows by subject prefix. Same
  limit (`TEST_SENDS_PER_MINUTE`, 3 a minute per address), two counters, so a merchant switching
  between the two screens gets six a minute. Accepted and written down rather than papered over with
  a count across two tables. A second, header-keyed window under the `campaign:` namespace sits above
  it as an anti-abuse brake; never the shared `anon:` key, which `/api/storefront/search` spends at
  600 a minute.
- **`campaign_*` events link to a screen their reader may not be able to open.** STORE subjects are
  gated on `settings` (`activity-subjects.ts`), while the campaign screens are gated on `customers`,
  so a settings-only member gets a link that redirects and a customers-only member never sees their
  own campaign events in the activity log. Recorded in groundwork and repeated here; fixing it wants
  either a subject type of its own or the `marketing` permission statement below.
- **A crash between the claim and the transport loses that one email.** The delivery row is written
  SENT before `sendEmail()` is called (rule 2 above), so a process that dies in that window leaves a
  row saying SENT for a customer who received nothing, and no retry will notice. It is the price of
  never duplicating a whole in-flight batch, and it costs one recipient in a window measured in
  milliseconds rather than the batch of twenty a stale-recovery used to re-mail.
- ~~**A campaign abandoned after partial delivery cannot be resumed.** `canSendCampaign` allows DRAFT
  and SCHEDULED only, so a campaign that lands CANCELLED halfway — a segment deleted mid-send, or a
  batch that burned the job's last attempt — has no way forward but a new campaign, whose delivery
  rows live under a different `campaignId`, so the `@@unique([campaignId, customerId])` does not help
  and everyone already reached gets a second copy. `canDeleteCampaign` also allows CANCELLED, so the
  delivery log — the only record of who was mailed — can be deleted with it. A resume would be a
  status transition plus reusing the same campaign row; it is not a schema change, just not built.~~
  — built in Phase 6, see Appendix U, and exactly as this paragraph predicted: a status transition
  reusing the same campaign row, no schema change. `canDeleteCampaign(status, resumable)` now refuses
  a CANCELLED campaign that could still be resumed, so the delivery log cannot be deleted out from
  under a resume.
- **Campaigns widen what ~~`customers:write`~~ `marketing:write` can read.** The block picker's two
  searches are campaign-owned and gated on ~~`customers:write`~~ `marketing:write` since Phase 7
  (Appendix V; the picker's own actions want `discounts:write` and `products:read`, which a campaigns
  member has no reason to hold), and they return every product and collection of the store — title,
  image and published state, unpublished ones included. Before this a member holding only that one
  right could not list the catalogue at all. The searches stay unfiltered because a merchant choosing
  a block should see that the thing they picked is not published; `assertSendable` refuses it at send
  time either way.
- ~~**Anyone who can edit customers can mail all of them.** A dedicated `marketing` statement in
  `src/server/permissions.ts` would be more precise, but adding a statement leaves every existing
  custom `OrganizationRole` row without it, so it is deferred — a door that gets heavier to move
  through, not one that is closed.~~ — closed in Phase 7, see Appendix V: `marketing` is a statement
  of its own, `customers:write` alone can no longer send, and the migration this bullet was waiting
  for granted `marketing` to every custom role that already held `customers:write`, so nobody who
  could send yesterday lost it.
- **Deliverability is untouched and untested.** Campaigns leave through the same `sendEmail()` and
  the same `EMAIL_FROM` as order confirmations, so a spam complaint against a campaign damages the
  reputation transactional mail depends on; the two should eventually be separate senders. There is
  no bounce or complaint feedback, so a dead address is a FAILED row and is mailed again by the next
  campaign. Locally everything lands in `.data/mail`, so no volume behaviour is exercised at all
  before production.
- **`Customer` is unique on `(storeId, email)` as stored, not case-folded**, so two rows differing
  only in case would each be materialised and each get a copy. Rare and pre-existing; a campaign is
  the first feature that would make it visible to a customer.
- **Email clients strip most CSS.** The preview is the real template with sample data, not a
  client-accurate rendering: a body that looks right in the iframe can render badly in Outlook, and
  nothing here can warn about it.

### What it is verified by

`tests/unit/marketing/campaign.test.ts` (the status machine, every schema refusal, the schedule
window, and that a value carrying markup is escaped on its way into the HTML body but not into the
subject), `tests/unit/marketing/unsubscribe-token.test.ts` (round trip, flipped byte, truncated
signature, another secret, no dot in the token, still valid a year on),
`tests/unit/marketing/render.test.ts` (the injected body, the block with its formatted price, the
footer, and the plain-text pass over injected HTML), `tests/unit/marketing/schedule-time.test.ts`
(a `datetime-local` value read in a named zone rather than the test process's own, summer time, the
two hours a year that are missing or doubled, and the round trip the dialog reopens on),
`tests/integration/campaigns.test.ts` against real Postgres (audience resolution, a 25-recipient send
across two batches, a batch replayed *mid-send* and one replayed when finished, **two overlapping
runs of one batch producing exactly one email per address** — the case that fails in twenty lines
without the claim, a late unsubscribe coming out SKIPPED, cancel mid-send, a segment deleted mid-send
and a batch burning the job's last attempt both ending terminally, a scheduled campaign edited into
an empty body being refused rather than mailed, unscheduling back to DRAFT and scheduling again, the
preview and test send carrying the sanitised body, the three-a-minute test budget, cross-store
unsubscribe targets, tenancy on every read and write), and `tests/e2e/marketing-campaigns.spec.ts` on
a store of its own — write a campaign with a product block, preview it, test it, send it, drain
`/api/cron/jobs`, assert exactly the two subscribed addresses got it with the product and a working
unsubscribe link and the third got none, follow one link, watch the consent flip in the database and
on the customer's timeline, and see the next campaign reach only the remaining subscriber; plus a
scheduled campaign that sends nothing before its time, comes back off the schedule as a draft, is
scheduled again and actually goes out on the drain after its moment passes. That spec reads the
store's own `ianaTimezone` out of the database and types the wall clock of *that* zone into the
dialog, then checks the instant stored is the one meant — so it would fail on the zone bug rather
than passing by accident on a machine whose browser zone happens to match the store's.

Two assertions the review asked for are not here. Nothing pins that `sendTestCampaignAction` mails
`session.user.email` and never an address from the client — `sendCampaignTest(storeId, campaignId,
draft, to)` takes the address freely and the rule lives in that one action, which has no session to
stand up in an integration test; the e2e asserting the test email arrives at the signed-in owner's
address is the whole of the cover — still true, and Phase 7 re-states it deliberately (Appendix V).
~~And no test exercises the two picker searches against a member holding `customers:write` without
`products:read`, which is the permission widening in the gaps above.~~ — the resource changed in
Phase 7 and the gates are pinned instead: `tests/unit/marketing/permission-gates.test.ts` fails
unless every campaign gate's resource list equals the `adminNav` Marketing entry's single resource,
which is the property that was actually worth holding.

### Appendix T, after the cross-area review

**The eternal token granted consent as well as removing it.** The unsubscribe token's whole defence
of never expiring is written above in one direction only: "an unsubscribe link has to work for as
long as the email exists". That is fail-safe for *taking consent away* and fail-open for giving it
back — and `resubscribeAction(token)` took the same campaign token as its only credential, read
nothing about the customer's current state, and wrote `SUBSCRIBED` / `SINGLE_OPT_IN` with
`userId: null` and the note "from a link in the campaign X", which is indistinguishable on the
timeline from the customer opting back in themselves. Worse than the crafted-POST version of it: the
page passed the customer's *live* consent into the panel, so merely opening any old campaign URL for
a customer who was unsubscribed by any route drew a one-click Resubscribe button. Anyone who ever
held a copy of any campaign email — a forward, a shared or archived mailbox, the URL still in browser
history — could undo a withdrawal years later. This appendix also contradicted itself about it:
"Nothing in this area moves a customer *into* `SUBSCRIBED`" and, three sections later, "Resubscribe
walks the same path back".

The grant direction now has its own capability. `signResubscribeToken()` mints a `u1~` token carrying
the moment it was minted, signed over `u1:<payload>` so no campaign token can be replayed as one, and
valid for thirty minutes; `unsubscribeAction` returns it in the reply to a *successful* unsubscribe
and `resubscribeAction` takes that one instead. The panel holds it in component state and draws the
Resubscribe button only when it has one, so an old link shows a customer their state and no button.
A campaign email found in an archive can still unsubscribe its reader for as long as the email exists,
and can no longer resubscribe them. `applyResubscribe` itself is unchanged — the fix is in who may
call it. `tests/unit/marketing/unsubscribe-token.test.ts` pins both directions of the refusal (a
campaign token is not an undo token under either version prefix, and the reverse), the expiry at its
boundary, and that a backwards clock does not mint freshness.

**`pnpm exec vitest run` was red on main.** The one test this area's commit edited outside its own
files — `tests/integration/api-tokens.test.ts`, widening an event window to `Date.now() - 1000` to
survive clock skew — swept in the nine creates and one revoke the four tests above it make against
the same store inside the same second, and failed three runs out of three. The slack was also about a
thousand times the real skew: Postgres's `clock_timestamp()` and `Date.now()` differ by 0–1 ms
against the local database. A wall-clock window was the wrong instrument; the query is scoped to this
token's own two events by the name every token message quotes, with `id` (uuid v7, so time-ordered)
breaking a same-millisecond tie. The suite is 1509 passing with one expected failure.

**A campaign block quotes the base price to every market.** `render.tsx` formats the featured
product or collection with `money(card.price, store.currencyCode)`, while every storefront surface
the block's link lands on runs the same card through `applyMarketToCard` / `marketPrice` for the
market the reader's country resolves to — and a non-primary market may carry any
`priceAdjustmentBps` and its own display currency. One email goes to everybody, so pricing it per
recipient is a real change and not one to make at the end of a wave; what is wrong is that neither
this appendix's gap list nor the editor said so. Both do now: the Featured card prints a line under
the picker whenever the store actually has a live market that prices differently
(`hasRepricingMarket`), so a single-market store sees nothing and a multi-market one is told before
it sends rather than by a customer afterwards. Nothing is mischarged either way — checkout resolves
the market itself at order time.

**Test hygiene, across the suite rather than this area.** Nothing has ever pruned `.data/mail`, and
`campaigns.test.ts` is by far its biggest writer: 113 files a run, which is more than the hundred
`/dev/mail` shows, so one run buries every real development email. It and `reviews.test.ts` now sweep
what they wrote through `tests/support/dev-mail.ts`, matching on the *recipient* rather than on a
timestamp — the dev server and a concurrent Playwright worker write into the same directory in the
same window and their mail is not ours to delete. (The 5.5 GB actually filling this disk is
`.next/dev/cache`, which is the dev server's and was left alone.) Separately,
`tests/e2e/phase0-platform.spec.ts` was the only spec in the directory that swept nothing: it created
two organizations and two accounts a run and removed none, which is where the 42 leftover stores and
42 leftover users in the local database came from. It has an `afterAll` now, and the 44 orphans were
deleted; two runs of it leave the database with exactly the demo store and its owner.

**Two pieces of housekeeping, all three areas at once.** `transferPermissions` and
`campaignPermissions` were copies four and five of the same six-line
`try requireStore(write) / catch AuthError → false` probe (a sixth was inlined in the reviews page),
while the gift-card copy had already factored out the generic version and kept it module-local. That
primitive is now `storeAllows(handle, permission)` in `src/server/session.ts` and all six sites are
one line each; it is a draw-the-button decision in every one of them, never an authorization
boundary, which each site still says. And the three areas added ten exported type aliases that
nothing references, on top of ten older ones in the same house pattern — every service takes
`raw: unknown` and parses with the schema value, so none of them ever had a consumer. All twenty are
deleted, repo-wide in one pass rather than only in the new files, since the pattern is older than
this wave.

## Phase 6 — hardening tail: groundwork and build rules (2026-09-18)

Phases 0–5 built the store. This wave asks the other question: what would break if somebody deployed
it and then left it alone for a year. It started from a production build and a read-only inventory of
the whole tree, which recorded **156 gaps**, deduplicated to **88 clusters**; **35** were shortlisted
against a bar of "a real store hits this, and the fix is provable locally", and **31** survived
verification against the code — the other four were refuted by reading the files they accused. Of the
31, **24** are work items below, one (`cron-budget-and-hobby-docs`) is split between groundwork and
the closing docs item, and one (`reconcile-counters`) is deferred with a reason. Nothing here is a
feature the roadmap promised and skipped; every item is something the app already claims, in a screen
or a comment or a doc, and does not do.

Three groundwork items land first, in one pass by one hand, for the same reason Phase 5 and 5b did it:
**no build item may edit `prisma/schema.prisma`, `prisma/migrations/`, the cron route's shape or the
actor plumbing.** If a builder discovers it needs a column, it stops and asks rather than racing a
second migration against the first.

- **One schema pass, three migrations.** Enum *values* first and alone
  (`20260918090000_phase6_enum_values`: `BOUNCED` and `COMPLAINED` on both `NotificationDeliveryStatus`
  and `CampaignDeliveryStatus`), because Postgres refuses to use a value in the transaction that added
  it and `migrate deploy` wraps each file in one — the same shape as the two enum-value migrations
  before it. Then `20260918090100_phase6_groundwork` carries the rest: `GiftCardHold` (the money twin
  of `InventoryReservation`, `@@unique([cartId, giftCardId])`), `Dispute` (store-scoped, keyed on
  `stripeDisputeId` so a webhook redelivery is an upsert) plus `@@index([stripeChargeId])` on
  `OrderTransaction` — a dispute names a charge, not always an intent — `EmailSuppression`
  (`@@unique([storeId, email])` plus the folded unique below, reason `BOUNCED|COMPLAINED|MANUAL`), `Discount.includeRestOfWorld`
  exactly as A.11 drafts it, `Review.email` made nullable, and three retention indexes
  (`StorefrontEvent.occurredAt`, `NotificationDelivery.createdAt`, `Job(status, finishedAt)`) because
  every existing index on those tables leads with `storeId` while the sweeps delete by a bare
  timestamp. **No new `JobType` values**: every confirmed approach reuses `CART_CLEANUP` and
  `STRIPE_EVENT_REPROCESS`, which are already in the enum. Then the one-statement
  `20260918090200_phase6_email_suppression_fold`, for the reason the next bullet gives.
- **Both new relations are required, which constrains the builder that uses them.** `Dispute.orderId`
  is `String` with `onDelete: Cascade`, not nullable — so `stripe-webhook-resilience` must resolve the
  order from the charge (`OrderTransaction.stripeChargeId`, indexed here for exactly that) or the
  payment intent *before* it writes, and return `IGNORED` when it cannot, the way `syncRefund` already
  does at `src/server/modules/checkout/stripe-orders.ts:196`. A dispute against no order is not a row
  this schema can hold. `GiftCardHold.cartId` is required and cascades too: a hold belongs to a cart
  and to nothing else, there is no `draftOrderId`, so the manual-adjustment and draft-order paths take
  no hold at all. The consequence crosses two group-2 items and needs a word between their builders:
  when `retention-sweeps`' `CART_CLEANUP` deletes a swept cart, the cart's holds go with it, and the
  only surviving trail of the money is the `DEBIT`/`CREDIT` `GiftCardTransaction` pair — so the sweep
  releases an unconsumed hold before it deletes the cart, not after.
- **The customer email fold is a second index, not a replacement.** The design said to drop
  `Customer_storeId_email_key` and recreate it over `lower("email")`. That is wrong here: Prisma
  manages that unique, the generated client's `storeId_email` compound selector is built from it, and
  every future `migrate diff` would try to put it back. So the plain unique **stays** and a hand-written
  `Customer_storeId_email_lower_key` sits beside it — `("storeId", lower("email")) WHERE "email" IS NOT
  NULL`, partial because a redacted customer's email is nulled and many such rows must coexist. The
  precedent is one file over: `AccessToken_live_name_per_store_kind`
  (`20260916130100_phase5_groundwork/migration.sql:341`). The `@@unique` keeps the
  `// -- migration SQL:` comment the schema already uses for constraints Prisma cannot express. A SQL
  check proved no store holds two customers whose emails differ only by case, and the migration opens
  with a `DO` block that **raises with the store id and the folded address** if one ever does, rather
  than letting Postgres fail on a ctid nobody can act on. `EmailSuppression` gets the identical
  treatment in `20260918090200_phase6_email_suppression_fold`, and for the identical reason: its model
  comment said "stored folded" while its `@@unique` was a plain case-sensitive btree, so two
  suppressions for one address could coexist and a read that forgot to fold would miss the row that
  says never to mail this person again. `EmailSuppression_storeId_email_lower_key` is not partial —
  the column is `NOT NULL`, so there is no null row to exempt — and it needs no `DO` guard, because
  the table was created empty one migration earlier and nothing writes to it yet. Both indexes are
  invisible to `migrate diff` and are therefore pinned by
  `tests/integration/phase6-groundwork.test.ts`, which is the only thing that would notice if a later
  pass dropped one. `email-bounce-suppression` still calls `normalizeEmail()` on the upsert and both
  read sites; the index is what makes forgetting loud instead of silent.
- **`Review.email` going nullable is the one schema change with a code tail**, and it was paid here so
  the retention builder inherits a green tree: `AdminReviewRow.email` and `ReviewRow.email` become
  `string | null`, and the two new delivery-status values needed labels and tones in
  `src/lib/marketing/campaign.ts`, the campaign report and the notifications settings page — total
  five one-line edits, no behaviour moved.
- **Actor and activity plumbing** hoists the seven private `type Actor` declarations into one
  discriminated union in `src/server/modules/staff/actor.ts`, widens the ten shared service signatures
  the Admin API calls, and adds `attributeToApp`/`appTitle` to `listActivity`'s select and the two
  subject timelines. **Widened, not relaxed**: a service that already took an optional actor keeps its
  `= null`, the three that required one (`createCustomer`, `updateCustomer`, `updateOrderNote`) still
  require one, and the two notification-template writers that print the actor's name into the Event
  message take `NamedActorInput` — the half of the union that always has a name, so their "Someone"
  fallback is unreachable. Every existing caller compiles unchanged, and no future one can quietly
  stop saying who did the write; `tests/unit/staff/actor.test.ts` pins both rules at compile time. It runs in
  groundwork because `order-view.ts` is wanted by three later items and `operations.ts`,
  `mutations.ts`, `core.ts`, `products/index.ts` and `collections/index.ts` by two each.
- **The cron route gets its final shape once.** `maxDuration = 60`, a `startedAt` at the top, a drain
  budget derived from the wall clock rather than a magic `50_000`, and the maintenance passes lifted
  out of the route body altogether into `maintenanceTasks` in **`src/server/maintenance/tasks.ts`** —
  an ordered list whose results the route spreads into the JSON, so a later item adds **one line to
  that file** and never opens the route. `STALE_MS` drops from 10 minutes to 5, because `vercel.json` schedules the cron at `*/10` and
  the stale window equalling the cadence means a function killed mid-drain leaves its job `RUNNING`
  until the next run is already underway; a test pins `STALE_MS < the interval parsed out of
  vercel.json` so the two can never silently converge again.

The 24 work items, in five parallel groups. Within a group the files are disjoint; the group boundaries
exist because three files are serializers — `orders/[id]/_components/order-view.ts` (wanted by four),
`orders/operations.ts` (three) and `customers/mutations.ts` (three). A fourth,
`api/cron/jobs/route.ts`, was wanted by five and drove the original numbering; it is not a serializer
any more, because groundwork moved the list of maintenance passes out of it into
`src/server/maintenance/tasks.ts`. The groups keep the shape the other three gave them.

**Group 1 — the front door, provable without touching a service module.**

- `platform-hardening` (L) — `checkEnv()` plus `src/instrumentation.ts`, auth and beacon rate limits, and invite-only signup; all three edit `src/server/auth.ts` and nothing else here does.
- `security-headers` (S) — `next.config.ts` alone: `poweredByHeader: false` and one `headers()` entry.
- `robots-and-sitemap` (M) — `getSitemapEntries()` has been complete, cached and callerless since Phase 1; the proxy matcher already excludes both paths.
- `best-selling-sort` (M) — `BEST_SELLING` is the schema default, the zod default and the shopper's second option, and the sort switch has no case for it.
- `customer-accounts-required` (S) — one guard in `assertReadyToPay`; the setting is enforced by a page redirect and nowhere server-side. **Needs no column, despite its flag** — if a builder starts writing a migration for it, something has gone wrong.

**Group 2 — data lifetime and money ordering, which the new schema unlocks.**

- `error-boundaries-and-404` (M) — there is no `src/app/layout.tsx` and exactly two error files, both under `(storefront)`. The recovery prop in this Next is `retry`, not `reset`.
- `retention-sweeps` (L) — `runRetentionSweep()` over `StorefrontEvent`, `Job`, `NotificationDelivery` and `StripeWebhookEvent`, plus the `CART_CLEANUP` handler the enum has always had and never owned. **`Event` is swept by nothing.** The inventory called it `StoreEvent`; the model is `Event`, it is the merchant-visible timeline, and deleting it would take order, customer and gift-card history with it — the test pins that exclusion so a later pass cannot quietly reverse it.
- `gift-card-hold` (L) — the card is charged at checkout and the gift card only when the order is placed, so two buyers can spend the same balance. `GiftCardHold` mirrors `InventoryReservation` end to end.
- `customer-write-path` (L) — consent has four write surfaces and checkout is the one that writes `emailMarketingState` with no `Event` and no webhook; the email fold becomes explicit through one `normalizeEmail()`. Both rewrite `findOrCreateCustomer`.
- `metafield-orphan-cleanup` (S) — `deleteOwnerMetafields` has zero callers and the schema comment already states the contract the code violates.

**Group 3 — the remaining correctness on paths that touch real money or real people's data.**

- `stripe-webhook-resilience` (L) — `charge.dispute.*` falls to `default: IGNORED`, so the admin keeps rendering PAID after the money is pulled back; plus reprocessing for events that failed. Both rewrite the same switch.
- `personal-data-retention` (M) — `redactCustomer()` beside `deleteCustomer`, reaching the reviews a customer FK cannot (`customerId` is `SET NULL`), and making `REDACTED` more than a dead badge.
- `deny-multi-location-split` (L) — the suite's one `it.fails`: a DENY variant no single location can cover is called out of stock while the store holds enough across two. The cause is in routing, not pricing.
- `campaign-resume` (M) — two paths land a partially delivered campaign in `CANCELLED`, and the replacement mails everyone who already received it.
- `verify-email-page` (S) — the first thing a new account sees is a JSON blob; there is no verify route at all.

**Group 4 — the merchant-visible features the admin already advertises.**

- `notifications-never-sent` (L) — six kinds carry `sent: false` and the settings screen says "Not sent yet"; "your order shipped" is the mail buyers expect most.
- `health-and-queue-visibility` (M) — 25 API routes and no health route, so `DEPLOY.md`'s only probe is a GET of the cron route, which does real work on every ping.
- `rest-of-world-free-shipping` (M) — `src/lib/commerce/discounts.ts` already declares and uses both flags, with a comment saying the column does not exist; now it does.
- `activity-log-attribution` (M) — the one screen whose whole job is saying who did what, naming the wrong actor twice. Groundwork did the row shape; this is the rendering.
- `order-edit-resume` (M) — the resume path is fully built in `orders/edit.ts`; the edit id lives in client state alone, so an interrupted save duplicates line items.

**Group 5 — what depends on files the earlier groups held, plus the docs.**

- `fulfillment-holds` (M) — only the holds third of its cluster. The fulfill screen instructs the merchant to "release the hold on the order page", pointing at a control that does not exist.
- `email-bounce-suppression` (M) — the Svix-signed Resend webhook, `EmailSuppression` enforced at both send sites, and `EMAIL_FROM_MARKETING` so bulk mail stops spending the transactional reputation.
- `media-url-rewrite` (S) — `publicUrl` is frozen into `MediaFile.url` at upload and never rewritten, so every image uploaded under one driver breaks when `STORAGE_DRIVER` flips.
- `docs-reconciliation` (S) — runs last and **alone owns `README.md`, `docs/DEPLOY.md`, `docs/PLAN.md` and `.env.example`**, so twenty code items never fight over four files.

Six things are deliberately not built, each for a reason worth keeping:

- **`reconcile-counters`** — confirmed and unblocked, but a detector with no observed drift, and it wants the cron route that already serializes four waves. Only four counters genuinely accumulate by increment, and their writes share a transaction with their sources, so the drift source is a future code path that forgets a counter, not a crash. Next wave, beside `retention.ts`, once the route is free.
- **Fulfillment scheduling and re-routing** — the other two thirds of that cluster. Both want `orders/operations.ts` (contested twice already) and scheduling wants a third claimant on the cron route. Holds earn the slot because the admin actively instructs the merchant to use them.
- **Signed direct-to-bucket uploads** — the other half of the uploads cluster. Real work on a path nothing exercises until real uploads start, and the honest first step is checking the platform's own request-body ceiling before writing a number into docs. The storage-URL rewrite ships now because it is a one-way trap; this follows.
- **Three-valued `CheckoutView.accountsEnabled`** — UX polish on top of a server invariant that will already be enforced, and it would pull `checkout/types.ts` into a group where `service.ts` and `snapshot.ts` are already spoken for.
- **Dropping `JobType.METAFIELD_CLEANUP` and `BEST_SELLING_RECOMPUTE`** — a Postgres enum migration for zero behaviour change, and a dropped enum value is awkward to reverse. The docs item records them as reserved values with no handler by design.
- **Webhook DNS rebinding** — the residual TOCTOU in `url.ts` is real and documented by the file itself, but registering an endpoint needs `settings:write` on a store, signup is invite-only, and there is no HTTP surface for it, so the only actors are the owner and staff the owner invited. Revisit the moment either of those changes. One correction for whoever builds it: `undici` is not installed and Node 24 exports no `undici` builtin, so Node's own `lookup` option does the job with no new dependency.

Standing rules for the wave, in the shape Phase 5b left them:

- **No build item edits `prisma/schema.prisma` or `prisma/migrations/`.** That is what this pass was for.
- **A maintenance pass is one line appended to `src/server/maintenance/tasks.ts`**, and `src/app/api/cron/jobs/route.ts` is closed for the wave — nobody edits it. The route iterates `maintenanceTasks` and spreads the results, so a new pass needs no change there at all. Two items append: `retention-sweeps` in group 2 and `stripe-webhook-resilience` in group 3. `health-and-queue-visibility` in group 4 appends **nothing**: it owns `src/app/api/health/route.ts`, and a probe that ran the housekeeping on every ping is the thing it exists to replace. A pass's `name` is a public key of the cron response — `tests/integration/cron-route.test.ts` checks the real list for the four documented names and for duplicates, because a second pass called `maintenance` would silently overwrite the first one's result.
- **A new test file is named for the item, not for the area**, whenever the natural home is a suite another item in the same group owns — hence `consent`, `free-shipping`, `notifications`, `sitemap`, `retention`, `best-selling`, `email-webhook` and `uploads` as their own integration files. `checkout.test.ts` is held by `customer-accounts-required` in group 1 and `deny-multi-location-split` in group 3 and by nobody else.
- **Docs are the closing item's alone.** No code item touches `README.md`, `docs/DEPLOY.md`, `docs/PLAN.md` or `.env.example` — including striking its own known-gap line, which the docs item does on its behalf. The forcing function is that item's `env-documented` test, which fails until every variable this wave introduces (`PLATFORM_SIGNUP_MODE`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM_MARKETING`, and the already-undocumented `GIFT_CARD_SECRET`) is in `.env.example`.
- **Three soft dependencies are invisible to the grouping** and need a word between builders rather than a file lock: `robots-and-sitemap` imports `classifyHost` from `src/lib/hosts.ts`, which `platform-hardening` changes in the same group; `error-boundaries-and-404` would like to hang `onRequestError` off the `src/instrumentation.ts` that `platform-hardening` creates, and does not own that file, so it asks; and the docs item's env test depends on all four variables above existing first.

## Appendix U — Phase 6 as built: hardening tail

All 24 work items shipped, in the five groups the section above lays out. This appendix records what
each one actually does, the decisions that are not obvious from the code, and — at the end — what the
wave knowingly left open. Nothing here is a feature the roadmap promised and skipped; every item was
something the app already claimed, in a screen or a comment or a doc, and did not do.

Six new environment variables and meanings came out of the wave: `RESEND_WEBHOOK_SECRET`,
`EMAIL_FROM_MARKETING`, `AUTH_RATE_LIMIT`, `ALLOW_PRODUCTION_SEED`, the already-undocumented
`GIFT_CARD_SECRET`, and a changed meaning for `PLATFORM_SIGNUP_MODE`. All six are in `.env.example`
and `docs/DEPLOY.md`, and `tests/unit/docs.test.ts` fails when a file under `src/` reads a literal
`process.env.NAME` that `.env.example` does not declare. Two blind spots are worth stating rather
than discovering: a dynamic read (`process.env[name]`, which is how `src/server/modules/webhooks/url.ts`
reads `WEBHOOK_ALLOW_HTTP` and `WEBHOOK_ALLOW_PRIVATE_HOSTS`) is invisible to the scan, and so is
anything outside `src/` — `prisma/`, `scripts/` and the config files. `.env.example` is the file the
scan compares against; a variable documented only in `docs/DEPLOY.md`'s table (the `VERCEL_*` ones,
`PLATFORM_IP`) has to be excused by the allowlist there, with its reason written next to it.

### Group 1 — the front door

**`platform-hardening`.** `checkEnv()` (`src/lib/env.ts`) is pure: it takes the environment as an
argument and returns `{ fatal, warnings }`, so `src/instrumentation.ts` decides what to do with it and
a test can ask about a production environment without becoming one. Under `NODE_ENV=production` four
values are fatal and the server refuses to start — `DATABASE_URL`, `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`, `ROOT_DOMAIN` — and the rest are warnings that name the fallback and its cost:
`CRON_SECRET`, `RESEND_WEBHOOK_SECRET`, the three secrets that derive from `BETTER_AUTH_SECRET`, and
the s3 driver without `S3_BUCKET` or `S3_PUBLIC_URL`. **Timing, corrected against an earlier
assumption:** this Next does *not* run the instrumentation hook during `next build`
(`registerInstrumentation` returns early on `NEXT_PHASE=phase-production-build`), so a build reports
nothing and a misconfigured deployment fails when its server boots. The hook is log-only under the
test runner.

`ROOT_DOMAIN` is now required in production for a specific reason worth keeping: without it
`classifyHost()` made every host look like an unknown store's custom domain, so the whole platform —
`/login` included — rendered "this store is currently unavailable", with nothing in any log. Outside
production the fallback moved from `localhost:3000` to `localhost:3210`, which is what everything
else has used since Phase 0.

`PLATFORM_SIGNUP_MODE=invite` is now enforced **server-side**: `POST /api/auth/sign-up/email` answers
403 unless a pending, unexpired `Invitation` exists for that address. The match is a case fold and
nothing more — `lower("email") = lower($1)` in raw SQL, deliberately not Prisma's
`mode: "insensitive"`, which compiles to ILIKE and would make `_` and `%` in the caller's own address
into wildcards. **Do not reintroduce `mode: "insensitive"` on an authorization decision anywhere in
this codebase**; it is a pattern match, not an equality test. Staff invitations are unaffected (the
accept-invitation page signs up through the same endpoint and the invitation is what lets it
through), and storefront customers use email OTP.

Rate limiting grew two users of the existing `ApiRateWindow` table. Better Auth's own limiter now
stores its windows there under an `auth:` prefix, keyed on `auth:{ip}|w{window}m{max}` — the *address*
and the matched *rule*, deliberately not Better Auth's own `{ip}|{path}`: its limiter runs in
`onRequest`, before the router matches, so the path in its key is the caller's text and 404s mint
keys too. Storing it verbatim made every made-up path a new durable row with a fresh budget, which is
both a write amplifier for an unauthenticated flood and a way to buy unlimited sign-in attempts by
varying the path. The consequence: `/sign-in` and `/sign-up` share one 3-per-10s window per address,
stricter than Better Auth's default and never looser. `AUTH_RATE_LIMIT=1` turns the limiter on outside
production — it must stay off on the dev server, because Better Auth resolves every caller to
127.0.0.1 in development and the e2e suite signs in dozens of times a minute. The storefront beacon
(`POST /api/events`) is capped at `EVENTS_LIMIT_PER_MINUTE = 600` per store per anonymous key; each
request carries up to 20 events, so it caps rows rather than page views, and a refused beacon is still
204 with no body so the browser never retries. Auth also now reads `x-real-ip` first and
`X-Forwarded-For` second for the address a window belongs to. Both prefixes are swept by the existing
`sweepRateWindows()` pass: no new model, no new maintenance pass.

`prisma/seed.ts` refuses to run when `NODE_ENV=production` or when the host of `DIRECT_URL` (else
`DATABASE_URL`) is not local, and prints the host it refused; `ALLOW_PRODUCTION_SEED=1` overrides. It
exists because the seed writes `owner@example.com / password123` with role `admin` — the one role that
may create stores even in invite mode.

Deliberately unchanged: `stores/new/create-store-form.tsx` is the one place outside `src/lib/hosts.ts`
that resolves a root domain, and it stays that way. It is a client component, so it can only read
`NEXT_PUBLIC_ROOT_DOMAIN`, while `hosts.ts` prefers the server-only `ROOT_DOMAIN` — importing the
helper there would render one value during SSR and another in the browser whenever the two differ,
which is a hydration mismatch rather than a fix.

**`security-headers`.** `next.config.ts` alone. Every response carries `X-Content-Type-Options:
nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(),
microphone=(), geolocation=(), browsing-topics=()` and an enforced `Content-Security-Policy:
frame-ancestors 'self'`; `x-powered-by` is gone. `Strict-Transport-Security: max-age=63072000;
includeSubDomains` is production-only and deliberately carries **no `preload` token**: preloading is
irreversible for two years and would cover every subdomain of `ROOT_DOMAIN`, so a merchant who wants
it must add it themselves once every store subdomain is HTTPS-only.

A second header, `Content-Security-Policy-Report-Only`, ships the policy we would like to enforce
(`default-src 'self'`, `object-src 'none'`, `form-action 'self'`, `img-src` with the bucket origin,
`script-src`/`connect-src`/`frame-src` with Stripe). It is report-only because a real `script-src`
needs a per-request nonce and a nonce cannot be prerendered under `cacheComponents`. Anyone adding a
new external origin — analytics, a font CDN, a second payment provider — adds it there, and
`tests/unit/next-config.test.ts` fails if an origin appears that nothing loads.

`/api/files/(.*)` gets a stricter CSP of its own, and both halves are load-bearing. A header set in
`next.config.ts` overrides one a route handler set on the same response, so without this rule the
site-wide CSP would erase the `default-src 'none'` the files route puts on an uploaded SVG. What it
does, said honestly: it **widens** that policy rather than restating it. The route applies its own
header only to `.svg`; the config rule cannot be conditioned on the extension, so it now covers every
type `/api/files` serves. That widening was checked in Chrome — a `.png` still renders as an image
document, a `.pdf` still opens in the built-in viewer — but it is a widening.

`next/image` is now limited to the bucket named by `S3_PUBLIC_URL` (plus the two local Supabase
hosts) instead of a `**.supabase.co` wildcard that would have let anyone use this deployment as a free
image CDN. `S3_PUBLIC_URL` is read when the config module loads, so changing it needs a redeploy, and
a value that is not an absolute URL now fails with `S3_PUBLIC_URL is not a valid absolute URL:
<value>` instead of a bare `TypeError` naming neither the variable nor the file. Because
`next.config.ts` is evaluated first, that failure arrives before `checkEnv()` ever gets to speak.

**`robots-and-sitemap`.** `/robots.txt` and `/sitemap.xml` exist as request-time metadata routes
(`src/app/robots.ts`, `src/app/sitemap.ts`), reading the Host header so one deployment answers
correctly for the platform host, for `{handle}.ROOT_DOMAIN` and for a connected domain. `src/proxy.ts`
was not changed: its matcher already excluded both paths. `getSitemapEntries()` had been complete,
cached and callerless since Phase 1.

The platform host allows `/` and disallows `/store/`, `/stores`, `/login`, `/signup`,
`/forgot-password`, `/reset-password`, `/accept-invitation`, `/theme-preview` and `/api`, and has **no
sitemap** — its `/sitemap.xml` is a valid empty `<urlset>`, not a 404. A store host allows `/` and
disallows `/cart`, `/checkout`, `/checkouts/recover`, `/account`, `/orders/`, `/invoices/`,
`/password`, `/search` and `/unsubscribe/`, and names its own sitemap. `/search` is on that list for a
different reason from the eight buyer pages: it carries no `robots:{index:false}` of its own, its
query string is unbounded, and the header search form GETs it from every page, so it was the one
storefront path a crawler could mine forever. A password-protected store disallows everything and
serves an empty sitemap, matching the `robots:{index:false}` the locked-store layout already sets; a
subdomain or connected domain no store answers to is closed too.

Canonical URLs name the store's **primary verified domain** when it has one, not the host that asked —
the same rule `primaryRedirect()` enforces on visitors, so the sitemap never advertises an address
that 301s away. A connected domain with `redirectToPrimary=false` keeps its own sitemap; with no
primary domain the asking host is used. Scheme is https except for `localhost`/`*.localhost`/`127.*`.
Security note worth keeping: **the Host header is never echoed into these URLs.** It is rebuilt from
what was resolved, and the asking header is kept only when it matches `/^[a-z0-9.-]+(:\d{1,5})?$/` and
names the same hostname, which is what preserves the local port. Without that, a Host of
`demo.localhost:3210"><x>&` produced a `<loc>` no XML parser accepts (Next does not escape it), and a
port on the primary domain gave one store two canonical origins.

Three content rules a merchant may notice: a blog is listed only when it has a published article (a
blog has no published flag of its own, and an all-drafts blog renders an empty listing); a policy page
is listed only when its body is non-empty, the same condition the storefront footer uses to link it;
and a merchant collection whose handle is literally `all` is left out, because `/collections/all` is
already the pseudo-collection's URL. Nothing reserves `all` as a collection handle —
`RESERVED_HANDLES` guards store handles only. Appendix L's "hidden pages and posts … are not in the
sitemap" is true for the first time, and `tests/integration/sitemap.test.ts` proves it against the
real database.

**`best-selling-sort`.** `BEST_SELLING` is the schema default for a collection, the zod default, what
the `all` pseudo-collection uses and the default of both storefront HTTP API routes — and until now
all of those silently meant "newest", because the sort switch had no case for it. It does now, and the
`default:` arm is only for an unmapped value.

The ranking is `bestSellerRank(storeId)`: units of `LineItem.currentQuantity` per product, over orders
of that store with `test = false` processed within a rolling `BEST_SELLING_WINDOW_DAYS = 90` days.
"Which orders count" is the analytics module's `orderScope`, copied deliberately so the shopper's
best-seller list and the admin's Top-products card never disagree about **which orders are sales**.
Only that clause is shared and the two should not be described as the same measure: the storefront
ranks by net units (`currentQuantity`), the admin card by net sales value over `quantity` with
refunded units counted separately. A cancelled order, or a line removed by an edit, zeroes
`currentQuantity` without touching `quantity`, so it leaves this ranking while the admin card still
counts its units.

No job, no cron pass, no enum value, no schema change: the ranking is computed inside
`getCollectionProducts`, which is `"use cache"` tagged `tags.products(storeId)`, and `place.ts`
already invalidates that tag after every order — so each sale expires the ranking it changed.
`JobType.BEST_SELLING_RECOMPUTE` stays a reserved enum value with no handler, by design.
`tests/e2e/phase1-catalog.spec.ts` was deliberately not changed: the demo store is seeded with no
orders, so a page-level assertion there would be vacuous.

**`customer-accounts-required`.** `assertReadyToPay` rejects a cart with no linked customer with
"Log in to complete this order" when `Store.customerAccounts = REQUIRED`, on both
`completeWithManualPayment` and `beginCardPayment`. It is a storefront-checkout rule only:
draft-order invoices and admin/draft placement call `placeOrder` directly and are unaffected. **Do not
over-claim it** — the guard tests "this cart is linked to a customer", not "a session is live". What
makes it hold against a surviving cart cookie is the logout change in group 2.

### Group 2 — data lifetime and money ordering

**`error-boundaries-and-404`.** `src/app/global-not-found.tsx`, enabled by
`experimental.globalNotFound: true`, answers every URL that matches no route at all with the app's own
404 page and HTTP 404. It exists because this app has **no `src/app/layout.tsx`** — `(platform)`,
`(storefront)` and `(preview)` each carry their own root layout, so a plain `app/not-found.tsx` would
have no layout to render inside. It renders its own `<html>`/`<body>`. The flag is experimental in
Next 16.3.5; if it is ever removed the page goes inert and the framework's stock 404 comes back, which
is what `tests/unit/next-config.test.ts` pins. The two storefront `not-found.tsx` files are unchanged
and still do their own job — they are the `notFound()` targets on a *matched* storefront route, which
is why a missing product still renders the store's shell with HTTP 200 and a noindex tag.

Error boundaries now exist per route group: `(platform)`, `(storefront)`, `(preview)`, plus
`global-error.tsx` for a failure in a root layout itself. All four print the error digest on screen,
because for anything thrown on the server the message is deliberately generic and the digest is the
only handle onto the server log — and the person who can quote it is the person looking at the screen.
**The recovery prop in this Next is `retry`, not `reset`**; anyone copying these files from memory
will get that wrong. The `(preview)` one is deliberately plainer: it renders inside the theme editor's
iframe, where there is no "go home".

`.gitignore` gained `src/app/**/e2e-error-probe*/`, because `tests/e2e/alone-error-pages.spec.ts`
writes two deliberately throwing routes into `src/app` and its `afterAll` does not run when the
process is killed; a new case in `tests/unit/next-config.test.ts` fails loudly if one is still on
disk. **The `alone-` prefix is load-bearing, not decoration**: `playwright.config.ts` routes
`/alone-.*\.spec\.ts/` to the `chrome-alone` project, which runs last, serially, after
`chrome-exclusive` — writing a route into `src/app` makes the dev server rebuild its route tree and
full-reload every open page, another worker's half-submitted form included. Rename the file without
the prefix and it silently joins the parallel `chrome` project and starts breaking its neighbours.
`tests/unit/docs.test.ts` now checks every `tests/e2e/…` path these documents name against disk, so
this particular drift cannot come back quietly.

**`retention-sweeps`.** `runRetentionSweep()` is the last maintenance pass, with its own wall-clock
budget, and every threshold is an exported named constant so docs cite rather than repeat them:
`StorefrontEvent` 400 days; `Job` SUCCEEDED 7 days and FAILED 90 days, with PENDING and RUNNING never
touched at any age; `NotificationDelivery` 90 days; `StripeWebhookEvent` 30 days and only status
PROCESSED, keeping RECEIVED, FAILED and IGNORED and staying far above the three days Stripe retries
for. Cart cleanup is its own `CART_CLEANUP` job: an ACTIVE cart goes after 60 days
(`ABANDONED_CART_RETENTION_DAYS`) unless it became an order, its recovery link is younger than 30 days
(`CART_RECOVERY_LINK_DAYS`), it carries a Stripe intent neither cancelled nor older than 90 days
(`CART_PAYMENT_GRACE_DAYS`), or it still holds a live `GiftCardHold` or `InventoryReservation`.
COMPLETED, MERGED and EXPIRED carts are never touched. `StorefrontEvent.cartId` is SET NULL so
analytics survive; the cart's own `MailingAddress` snapshots go only when nothing else points at them.
Volume caps: `SWEEP_LIMIT` 20,000 rows per statement, `CART_SWEEP_LIMIT` 2,000 carts,
at most one cleanup in flight and one every `CART_CLEANUP_INTERVAL_MS` (6 hours).

`CART_CLEANUP_BUDGET_MS` is 5 seconds, not the 20 first proposed: it has to stay under the smallest
drain that can claim the job, because `kickJobs()` runs the queue inside `after()` on an ordinary
request with a 15-second budget and checks its clock only between jobs — a cleanup killed mid-run
leaves its `Job` row RUNNING until `recoverStale()` finds it and burns one of three attempts.

**The `Event` table is swept by nothing, deliberately.** It is the merchant-visible timeline behind
order, customer and gift-card history, and `tests/integration/retention.test.ts` pins the exclusion
both with old rows that survive and with a source scan, so a later pass cannot add it by analogy with
`StorefrontEvent`. The gap inventory's "StoreEvent" was this table and the claim was wrong.

Two consequences worth stating. The **Abandoned checkouts** screen reads exactly the carts
`CART_CLEANUP` deletes and has no date filter of its own, so it is now capped at 60 days — the one
merchant-visible surface this sweep shortens, and deliberate: the recovery link dies at 30 days, so a
checkout twice past that is a row nobody will act on. And the analytics **last 12 months vs the
previous 12** comparison reaches past the 400-day floor, so the earlier period can show short; every
preset's own primary window is inside the floor. `JobType.CART_CLEANUP` stops being a reserved enum
value: it is registered and armed. `METAFIELD_CLEANUP` and `BEST_SELLING_RECOMPUTE` remain reserved
with no handler, by design.

**`gift-card-hold`.** Gift card money is taken at checkout freeze time, not at placement. A card
applied to a CARD checkout is debited the moment the PaymentIntent is created — a `GiftCardHold` row
plus a DEBIT `GiftCardTransaction` noted "Held for checkout" — and the order stamps that same DEBIT
with "Used on order #…" instead of debiting again. The manual, free, draft-order and admin paths take
no hold (`GiftCardHold.cartId` is required, there is no `draftOrderId`) and still spend the card at
placement exactly as Appendix K describes. An abandoned or declined card checkout leaves the money
held for `CHECKOUT_RESERVATION_MINUTES` (30) — the same window as the stock reservation, expiring at
the same instant — and the maintenance pass gives it back with a matching CREDIT ("Checkout hold
returned"), rewriting the returned DEBIT's note to "Held for checkout (returned)". Those four strings
are merchant-visible in the gift card's ledger.

"Used on order #N" is stamped only for the cards the order actually pays with. A hold claimed by an
order that then does not spend that card — a card deactivated between the price freeze and a manual
completion — has its DEBIT marked returned and its money credited back, so the ledger never claims a
card paid for an order with no gift card transaction. **Known and deliberate:** a hold's DEBIT is
found by content (newest unclaimed hold DEBIT on that card for that amount), because
`GiftCardTransaction` has no hold id. When one card carries two live holds of the *same* amount, a
release or a consume may rename the interchangeable row rather than "its own". The aggregate ledger
and the balance are exact either way. Keying the DEBIT to the hold row wants a `giftCardHoldId`
column, i.e. a migration — a later wave, not a defect.

The cron's `maintenance` pass gains a third key, `giftCardHoldsReleased`, beside `released` and
`emails`; monitoring that reads only `released` keeps working. No new environment variable, no new
maintenance task, no new `JobType`. The "count the cart's own gift card holds as spendable" add-back
now lives inside `loadCheckoutContext`, directly beside the identical add-back for the cart's own
stock reservations, so any future caller gets both halves of "what this cart already holds" or
neither. `CART_CLEANUP` must keep skipping a cart with a live hold: a deleted cart cascades its holds
away, and after that the only trail of the money is the DEBIT/CREDIT pair.

**`customer-write-path`.** `src/server/modules/customers/consent.ts` is now the single
email-marketing consent write for all four surfaces — the admin control, the campaign unsubscribe
link, the customer account page and the checkout opt-in. It runs inside the caller's transaction and
neither opens one nor kicks the queue, which is exactly what unblocked the `updateCustomerProfile`
deadlock Appendix T recorded. It lives beside `mutations.ts` rather than inside it because
`mutations.ts` imports from `orders/core.ts`, so `core.ts` calling back into `mutations.ts` would
close an import cycle.

The checkout opt-in is written by `recordCheckoutOptIn` (exported from `orders/core.ts`), called by
`placeOrder` **after** the customer's order statistics are incremented. Two consequences: the
`customers/update` it queues carries the counters *including* that order (it used to say 0 orders, 0
spent for a customer created at checkout, forever), and the customer row lock is taken after the stock
locks, so a signed-in checkout cannot deadlock against a guest one. `findOrCreateCustomer` is now only
find/create plus the "created" timeline entry plus `customers/create` — and that last emission is new:
before it, a receiver subscribed to `customers/create`, the usual way a store syncs new customers into
an email tool, never learned the customer existed and got an update for an id it had no record of.

Behaviour a webhook receiver or a merchant will see: the customer's own account page now queues
`customers/update` when they change their consent (it previously wrote the Event and sent nothing); a
customer created by checkout gets a "created" timeline entry and, when the box was ticked, an
`email_marketing_consent` one, the same pair the admin's new-customer form writes; checkout consent
entries carry no `userId`; the message ends with ", from the opt-in at checkout" or ", from the
customer's own account page" depending on the surface. A signed-in buyer's opt-in is recorded at all
now — it was silently dropped. An already-SUBSCRIBED buyer is never re-announced and a
CONFIRMED_OPT_IN is never downgraded by ticking a box.

`Customer.email` carries **two** unique indexes and both are load-bearing: the Prisma-managed
case-sensitive one, whose compound selector the generated client is built from, and the groundwork's
`Customer_storeId_email_lower_key` on `(storeId, lower(email))`, partial on `email IS NOT NULL`
because a redacted customer's email is nulled. `uniqueViolationField` maps both to the email field so
the admin message is the same whichever fires, and `normalizeEmail()` is the one fold every writer
goes through. Worth repeating wherever the ILIKE hazard is already documented: Prisma's
`{ equals, mode: 'insensitive' }` compiles to ILIKE with the *searched* value as the pattern, so `_`
and `%` in a buyer's own address match a different customer. The customer write path no longer uses
it; `customer-accounts/session.ts`, `draft-orders/index.ts`, `checkout/context.ts`, `orders/place.ts`
and `notifications/index.tsx` still do on equals-on-email lookups, and are candidates for a later
pass. The `contains` search lookups are fine — a search box is allowed to be fuzzy.

Logging out of a storefront account now unlinks the cart. `endCustomerSession` takes an explicit
`{ unlinkCart: true }` and **only the storefront logout action passes it**, because the unlink is a
write — it clears `Cart.customerId`, cancels the open Stripe PaymentIntent and releases the cart's
reservations and gift card holds — and the function's two other callers are a page render that met a
disabled customer and a failed login, neither of which may move money from a GET or fail a render.
This is what makes "customer accounts REQUIRED" actually hold: the guard reads `Cart.customerId`, not
whether a session is live, so before this a buyer who logged in once and out again could still
complete an order with the surviving cart cookie. The cart is not emptied and a COMPLETED cart is
never touched.

**`metafield-orphan-cleanup`.** `deleteOwnerMetafields` had zero callers; it now has them. Owner
deletes covered: products, product variants (both paths — removing a variant by editing the product
sweeps that variant's metafields in the same transaction, not only `deleteProducts`), collections,
draft orders and discounts. `deleteCustomer` was moved onto the same helper so every owner type does
it the same way. Metafields have a polymorphic owner and therefore no FK and no cascade, so the
contract is the one the schema already stated — **deleting an owner removes its metafields in the same
service call** — not Appendix I's "orphan cleanup is a job".

The activity log deliberately outlives its subject for products, collections and everything except
customers, and `tests/integration/products.test.ts` asserts both halves so a later sweep cannot
quietly reverse it. Measured consequence, recorded rather than fixed: about 190 of 198 PRODUCT events
in the dev database point at products that no longer exist, and the activity log links each row to a
subject page, so those are dead links. Whether to sweep them is a separate decision, not an accident.

### Group 3 — money and people

**`stripe-webhook-resilience`.** The endpoint must now be subscribed to **thirteen** events, which is
exactly what `handleStripeEvent` switches on (listed in `docs/DEPLOY.md` §5). Two things about that
list are worth saying rather than folding in silently: the five `charge.dispute.*` events are new, and
the three `refund.*` events have been *handled* since Phase 4 but were never in the doc, so a merchant
who followed it exactly never received them — `charge.refunded` covered most of the same ground, which
is why nobody noticed.

A disputed order stays PAID on purpose and `OrderFinancialStatus` gains no DISPUTED value: the status
is derived from `OrderTransaction` rows (Appendix B.1) and a chargeback moves none of them. The order
page shows the dispute beside the financial badge instead — amount, reason, when it was recorded, the
response deadline, and a note that evidence is submitted in the Stripe dashboard, because this app
never writes to Stripe on the merchant's behalf for a dispute. A dispute the store wins disappears
from the card; the timeline keeps every transition. When an order carries several, the card prefers an
OPEN one over a LOST one, because the open one still has a deadline the merchant can act on.

**Inquiries are not chargebacks, and the admin now says so.** Stripe's `warning_*` statuses are a bank
asking before anything is charged back, and Stripe withdraws nothing during one, so the card reads
"The buyer's bank is asking about a payment of X … Nothing has been taken back yet" and a
`warning_closed` reads "closed without becoming a chargeback". Only a real chargeback claims money is
being held. `charge.dispute.created` fires for inquiries too — Amex and Discover reach this first — so
this is the common case, not the corner. A `created` redelivered after the dispute closed is dropped
rather than walking the row backwards, and the webhook row's error column records why instead of a
silent success. ~~Smaller fact: the card says "Recorded <date>", not "Opened", because `Dispute.createdAt`
is when this app wrote the row and a redelivery or replay can put that days after the bank acted; a
`stripeCreatedAt` column would fix it in a later wave.~~ — done in Phase 7, see Appendix V: the card
says "Opened <date>" from Stripe's own `created`, and "Recorded <date>" only when no Stripe date ever
reached us.

Reprocessing: failed and abandoned `StripeWebhookEvent` rows are re-armed by the `stripeEvents`
maintenance pass, whose numbers are all exported constants — a 30-day scan window, a 15-minute floor
before a RECEIVED row with no `processedAt` counts as abandoned, 3 queue retries per arming, 100 rows
per scan, job priority 150 (behind customer-visible mail at 100, ahead of cart cleanup at 200). **At
most 6 dispatches of one event over its whole lifetime**, route and jobs together, and that really is
the ceiling: the scan refuses to arm a row carrying more than `STRIPE_EVENT_ARM_CEILING = MAX -
JOB_MAX = 3` attempts, which is what stops one more arming spending its 3 job attempts past the cap.
The replay needs no Stripe key of its own — the whole payload is stored, so a replay re-dispatches it
without re-verifying a signature. A new activity-log action, `stripe_event_failed`, is a critical
STORE event written **once** when an event can no longer be retried (past the ceiling *and* with no
reprocess job pending or running, so "will not be retried" is true when it is written). It names the
event, its type and the last error, and is the only surface `StripeWebhookEvent` has. A row the route
could not attribute to a store — a `charge.dispute.*` payload carries the merchant's own metadata, not
ours — is resolved from the stored payload back through the charge or intent to the
`OrderTransaction`, and the resolved store is written onto the row; only a genuinely unresolvable row
goes to the server console instead.

**`personal-data-retention`.** `redactCustomer(storeId, customerId, userId)` is the erasure path for
the customer `deleteCustomer` refuses — anyone who has ordered. No schema change, no new `JobType`, no
new webhook topic, no new environment variable. It is reached at Customers › a customer › More actions
› **Redact personal data**, behind `customers:write`, with a confirmation that lists Removed and Kept
and says plainly which mail stops and which does not. Afterwards the menu item is disabled and reads
"Personal data redacted", and the Delete dialog for a customer with orders ends with 'Use "Redact
personal data" instead.'

What it **removes** (the constants `REDACTION_REMOVES` / `REDACTION_KEEPS` hold the same sentence for
the timeline entry): their name, email, phone, note, saved addresses, custom fields and customer
timeline; the checkouts they abandoned — matched by `customerId` **or** `lower(email)`, so a checkout
left while signed out is covered, since `Cart.customerId` is only ever written from a storefront
session while the recovery sweep selects on the email column alone; the address kept in every past
`CampaignDelivery.recipient` (the delivery row stays, still pointing at the customer, as the record
that they were mailed — the campaign report prints "Redacted"); and their name and email on every
review they left. What it **keeps**: their orders — line items, name/address snapshots and
`Order.email`, the address that order was placed with — the order's own timeline, which quotes that
address, and the rating, title and body of every review. Reviews match on `customerId` or
`lower(email)` in raw SQL for the same ILIKE reason as everywhere else, and the author becomes
`REDACTED_AUTHOR_NAME` ("Deleted customer").

`CustomerEmailMarketingState.REDACTED` has a writer for the first time, and REDACTED beside a null
email is what takes the person out of the campaign audience. `EmailSuppression` is deliberately **not**
written by redaction — that table is for addresses that bounced, and a redacted customer has no
address to put on it. Consent cannot be written back over a redaction (`updateMarketingConsent`
returns `{ changed: false }`, so an old unsubscribe link is a no-op rather than an error) and neither
can the details: `updateCustomer` refuses a change to name, email, phone or note, and the address
mutations refuse outright — otherwise a staff member could leave a row with an email, an order
history, a REDACTED badge and no way to redact it again. Tags, the tax exemption and comments stay
editable: they are the store's notes about the row, not the person.

Two corrections that went out with an earlier draft of this item and must not be inherited. First, it
is **not** true that "every other mailer resolves a null address and logs SUPPRESSED" — that holds for
campaigns and abandoned-checkout recovery, not for the seven transactional order mailers, which
address `Order.email`. The handoff that fixed it properly is in group 4 below, and the dialog now
promises what actually happens. Second, `deleteReviews`' doc comment no longer claims to be "the only
way to take a person's email out of the store": `redactCustomer` is, and it keeps what was written.

~~Known warts in files this item did not own: the orders list falls back to `customer.email` for a
customer with no name, so an order whose customer was redacted shows a blank buyer name (the order's
own email snapshot is intact and the order is still searchable by it), and `DiscountUsage.email` also
keeps the address after a redaction.~~ — both closed in Phase 7, see Appendix V: redaction now also
clears `DiscountUsage.email` and rewrites the recipient and subject of every customer-audience
`NotificationDelivery` that names the person, and the orders, returns and draft-order lists name the
buyer by the order's own email when the customer row has nothing left, so "No customer" appears only
for a row that truly has neither. Two limits Phase 7 kept on purpose and restates there: a staff
alert keeps its own recipient, and a once-per-customer discount check loses its email half after a
redaction.

**`deny-multi-location-split`.** A cart line can now be routed to more than one location. The line
stays **one** `LineItem`, priced once and whole; it gains one `FulfillmentOrder` (and one
`FulfillmentOrderLineItem`) per location it draws from. No schema change — the unique is per
(fulfillmentOrder, lineItem), so one line item legally appears in two fulfillment orders. The splitting
rule, for anyone who has to explain an assignment: a whole-line assignment is preferred, then a line
that fits one location whole is kept whole, and only the remainder is taken in location rank order
(`fulfillmentPriority`, then default, then id). A line the locations cannot cover even together is
**not** partially split — it stays whole and flagged, exactly as before.

Merchant-visible consequence: a split line ships as two parcels, so the buyer is quoted the delivery
rate of each location group. Price-based rate conditions are unaffected, because the line's discounted
total is prorated over its parts (round down, last part takes the remainder) so a "free over $50"
threshold still measures the real cart total. Behaviour changed under CONTINUE as well as DENY: a
CONTINUE line the locations cover only together used to go to the top location whole and flagged —
driving `available` negative and opening the order with an `INVENTORY_OUT_OF_STOCK` hold — and is now
two ordinary parts, so that case no longer oversells and no longer opens with a hold. A CONTINUE line
the locations cannot cover even together still oversells the top location and still opens a hold.

One limit worth a line because it is invisible from routing: **a split is given up when the delivery
engine cannot price it.** Routing knows nothing about delivery profiles, and a profile's location
groups need not list every location, so a part sent to an excluded location would leave that (profile,
location) pair with no rate and make the *whole cart* unshippable, taking every other line's rate with
it. `priceCart` re-routes such a cart with `splitLines: false` and keeps that answer when it can be
priced, so the buyer sees "this line is out of stock" rather than "we don't ship to your address".
Ship mode only; a pickup cart is unaffected. Two callers deliberately never split: local pickup (one
handover at one counter) and order editing — an added line only two locations could cover together is
still refused, because an addition is written as one line item in one fulfillment order.

~~Behaviour this wave introduces, and so not a pre-existing quirk: when a refund restocks
**already-shipped** units of a split line and the merchant picks no location, all of them go back to
the first shipment's location, because the refund screen offers exactly one location per line.
Unfulfilled units are always restocked at their own shipment's location. Follow-up: the refund screen
should offer a location per shipment for a line that shipped from more than one place.~~ — closed in
Phase 7, see Appendix V: with no location chosen, a line's shipments are walked oldest first (skipping
what earlier refunds already took) and each location gets its own movement, so shipped units go back
to the shelf their parcel left from. Unfulfilled units are unchanged, and an explicit location on the
refund still wins and sends everything there.

The suite now has **zero expected failures**: the `it.fails` KNOWN GAP case in
`tests/unit/commerce/pricing.test.ts` is an ordinary passing test.

**`campaign-resume`.** `canResumeCampaign(status, logged)` and `resumeCampaign()` reuse SENDING, as
Appendix T predicted, with no schema change. The contract: CANCELLED → SENDING with `sendCursor`,
`audienceSize` and the three counts left alone (`startSending()` resets them; resume must not),
CANCELLED delivery rows back to PENDING while SENT rows stay SENT, the job armed under
`campaignJobKey(id)` in the same transaction, and `assertSendable()` run before the claim so a deleted
segment refuses with the segment's own words instead of resuming into nothing. Resume also requires at
least one real (non-test) delivery row: a campaign cancelled straight from SCHEDULED never walked its
audience, so "resuming" it would mail the whole list — it is refused with "there is nothing to carry on
from" and the button is not rendered. New activity-log action: `campaign_send_resumed`.

Deleting a campaign changed with it. `canDeleteCampaign` now takes `(status, resumable = false)` and
is DRAFT || (CANCELLED && !resumable): a stopped campaign that could still be resumed cannot be
deleted, because its delivery log is the only record of who was mailed and it cascades on Campaign —
but one that can *never* be resumed (segment deleted, featured product unpublished, nobody subscribed)
**can** be, because it is otherwise a row the merchant can do nothing with: not editable, not
resumable, not deletable. `deleteCampaign` takes the store context rather than the store id now,
because deciding that means asking `assertSendable`. The report screen grew a Delete action for
exactly that case, and shows the reason Resume is unavailable instead of the "carries on from here"
promise.

**`verify-email-page`.** Phase 0's fifth platform page exists: `/verify-email`. The verification
email's link carries `callbackURL=/verify-email`, so Better Auth redirects there instead of answering
a browser with JSON; the page reads `?error` to tell TOKEN_EXPIRED and INVALID_TOKEN from success, and
`autoSignInAfterVerification` means a successful click arrives already signed in. Verification stays
optional (`requireEmailVerification: false`) and the copy says so.

The resend is a server action spending its own window under the namespace `verify-email`: **3 a minute
per caller where forwarding headers are trusted, 30 a minute where they are not**, because
`anonKeyFromHeaders` then hashes every anonymous caller to one "unknown" bucket and a limit of 3 would
let one visitor lock out everybody else. `anonKeysArePerCaller()` is exported from
`src/server/api/rate-limit.ts` so the next caller with the same problem picks its number the same way
rather than guessing. The action never rethrows a transport failure — it logs and returns the same
neutral answer for every address — because Better Auth only reaches the transport for an address that
exists and is unverified.

### Group 4 — what the admin already advertised

**`notifications-never-sent`.** Settings › Notifications no longer shows "Not sent yet" for six rows:
Order picked up, Shipping update, Out for delivery, Delivered, Customer account welcome, and the staff
Payment failed alert. The only remaining "Not sent yet" is Payment instructions, which is part of the
order confirmation by design. No schema change — all six were already `NotificationKind` values.

Marking delivery progress on the order page now opens a dialog with "Send a '<Status>' email to the
customer", checked by default and disabled when the order has no email address; the status is recorded
either way and the checkbox only decides the email. Attempted delivery and delivery failure are
accepted by the service but not offered in the menu, and send nothing. **Emails are deduplicated on
the change, not on the status**: recording a status the fulfillment is already in changes nothing and
sends nothing (a double click), while marking a status the parcel had already left — a parcel back at
the depot marked "in transit" again — is a new change and sends another email. The three new job
unique keys are armed at most once *ever*, never re-armed: `delivery-update:<fulfillmentEventId>`,
`customer-welcome:<customerId>`, `staff-payment-failed:<stripeEventId>`. So a buyer declined on a
second card raises a second alert even though Stripe reuses the PaymentIntent, while a redelivery or a
replay raises none. The staff Payment failed email goes to Settings › Checkout › staff notification
recipients, falling back to the store's own address, exactly like New order and New product review.
The welcome is sent the first time someone signs in and an account is created for them.

This item also closed the handoff group 3 left: `prepare()` now answers SUPPRESSED with "The
customer's personal data was redacted" for every customer-facing order and draft-order notification of
a REDACTED customer, staff mail about the same order being unaffected. It covers gift cards too — a
card whose address resolves to the order email of a redacted customer is suppressed, the admin's
Resend refuses to fall through to that address and asks for one instead, and a card bought *for
somebody else* is unaffected, because the erasure is the buyer's. The redaction dialog and timeline
entry now say the stop is total, and it is.

**`health-and-queue-visibility`.** `GET /api/health` is the post-deploy probe: `{"ok":true}` or 503
`{"ok":false}`, `Cache-Control: no-store`, one `SELECT 1` and nothing else — no maintenance pass, no
job claimed, no job enqueued, which `tests/integration/jobs.test.ts` asserts by counting rows either
side of a call. That is the whole point: the old probe was a GET of the cron route, which does real
work on every ping, and a probe that does work cannot tell you whether the app is healthy — only
whether the work succeeded. With `Authorization: Bearer $CRON_SECRET` (compared in constant time, no
new variable) it adds `{ db, pendingJobs, oldestPendingAgeMs, failedJobs24h }`. `oldestPendingAgeMs`
is how many milliseconds late the oldest **due** job is, and null when nothing is due — that is the
number that says the drain has stopped, while a backlog scheduled for tomorrow is not a problem. A
wrong or stale token is not an error: it gets the public body, so a rotated monitor secret never reads
as an outage. The cron route keeps its own job and is documented as the scheduled drain and a way to
kick the queue by hand, never as a monitor.

New screen: **Settings › Jobs**, behind `settings:read`, with Retry on failed rows behind
`settings:write`. It lists this store's unfinished and failed background work (kind, status, attempts,
age, when, last error) and filters by status and kind. The time column is headed "When" and each row
says which kind of time it is — "Runs 4:20 pm" for work still ahead, "Gave up"/"Finished" for work
that is over. Documented decision: `Job.storeId` is nullable, and a job with no store id is
platform-level work that is never shown to a store's staff and cannot be retried by them; the
deployment's own view of those rows is the health probe, which counts every job of every store.

**`rest-of-world-free-shipping`.** Discounts › Free shipping › Countries › Selected countries now has
an "Include the rest of the world" checkbox, and the Summary card says so ("Free shipping to 2
countries and the rest of the world"), in the editor and in the list. It is only offered — and only
ever stored true — for a FREE_SHIPPING discount restricted to selected countries; choosing "All
countries" or another kind forces it off, both in the zod schema and in `saveDiscount`.

What "rest of the world" means, so the docs match the code: the destination matched the **default
delivery profile's catch-all zone** rather than a zone naming its country, which is the same decision
`matchZone` makes when it prices rates (`destinationIsRestOfWorld`, called from `priceCart`). Three
consequences: a country a zone names for only some of its provinces is *not* rest of world for the
other provinces (that address is simply unshippable); a store with no rest-of-world zone never
triggers the flag; and **only the default profile decides it**, so in a store with custom delivery
profiles the flag can differ from the zone that actually priced a line's rate. That is a deliberate
scope decision — the destination belongs to the cart, not to one line's profile — and this sentence is
its only record. Discounts are not exposed by the Admin API at all, so nothing was added there and no
new API version was needed; if they are ever exposed, `includeRestOfWorld` belongs beside
`destinationSelectionType`/`destinationCountryCodes`.

**`activity-log-attribution`.** An Admin API write is recorded as an app, not as the person who
created the token: `Event.userId` null, `attributeToUser` false, `attributeToApp` true, `appTitle`
`"<token name> (Admin API)"`. `ApiActor.userId` still exists and still holds
`AccessToken.createdByUserId` — it is what the token screens show — and its comment now says exactly
that. Nothing about staff attribution changed and webhook payloads are unaffected. The activity log's
fourth column and its filter are now **"Made by"** rather than "Staff", because the column holds apps
as well as staff: an app row prints the app's name with a small "App" tag, and a row with no actor at
all (a checkout, a scheduled job, an incoming webhook) still shows an em dash. The filter keeps its
"Customers and apps" bucket and adds an **Apps** group listing every app that has written to this
store's log, by the title recorded at the time of the write. This is also what closed Appendix S's
"the submission event shows as a System event".

**`order-edit-resume`.** Pure TypeScript over the `OrderEdit` columns that already existed. An edit
that died between its transactions — an `OrderEdit` row whose `appliedAt` is still null — is shown on
the order page as an **Unfinished edit** banner: what it already put on the order, how much of the
balance that accounts for, and whether its refund half went through, with a "Resume the edit" button
linking to `…/edit?edit={orderEditId}`. The banner describes the order **as it stands**: if a later
edit or refund has taken the added units back off, it says so rather than repeating what the first
transaction wrote. The edit screen adopts `?edit=<uuid>` as its submission id **only** when the
service confirms it names a live unapplied edit of that order, so saving finishes the existing edit
instead of starting a second one that would put the same items on twice; a stale or invented id is
ignored. A resumed edit can be saved with nothing selected — that records the edit as it stands,
stamping `appliedAt` and writing the timeline entry, and moves neither money nor stock; it is how a
merchant who decides not to take anything off clears the banner, and when neither half wrote anything
the entry reads "Order edited: nothing was added or removed". The banner is shown only to staff with
orders `write` and never on a cancelled or archived order, because the edit screen refuses to open on
those.

### Group 5 — the tail

**`fulfillment-holds`.** The order page's shipment card has "Hold fulfillment" (reason plus optional
note) and a Release button per hold. No new environment variable, no schema change, no migration:
`FulfillmentHold` and the HOLD/RELEASE_HOLD half of the state machine already existed and were
unreachable, while the fulfill screen actively instructed the merchant to "release the hold on the
order page".

Staff may place only three of the five `FulfillmentHoldReason` values — INCORRECT_ADDRESS,
HIGH_RISK_OF_FRAUD, OTHER (`MANUAL_FULFILLMENT_HOLD_REASONS` in `src/lib/commerce/order-status.ts`).
AWAITING_PAYMENT and INVENTORY_OUT_OF_STOCK stay the order writer's. An AWAITING_PAYMENT hold cannot
be released by hand while the order still owes money — marking it paid is what clears it, unchanged
`markAsPaid` behaviour — but "marked as paid" is only the way out *while there is a balance*: if the
balance reaches zero another way (an edit takes the priced line off an unpaid order), `markAsPaid`
refuses and the order page offers the Release button instead. An INVENTORY_OUT_OF_STOCK hold has no
automatic release and is cleared from the card like any manual one.

A hold is **per fulfillment order**: on a line routed to two locations (group 3), holding one shipment
leaves the other fulfillable, and the order only reads "On hold" when every open shipment is held. Two
new timeline actions, `fulfillment_hold` and `fulfillment_hold_released`, both attributed to the staff
member or app that did it. No new webhook topic: a hold or release emits `orders/updated` through
`recomputeOrder` when the order's fulfillment status changes, which is what every other
fulfillment-order change has always emitted. `tests/e2e/orders-fulfill.spec.ts` now cleans up after
its hold test — the order it places is deleted and the stock it consumed is put back, both the units
taken out of `available` at placement and any still `committed` when cleanup runs — so the demo store
is left as it was found even when an assertion fails mid-test.

**`email-bounce-suppression`.** `POST /api/email/webhook` is the Resend endpoint, Svix-signed, and the
signature is the only door: with `RESEND_WEBHOOK_SECRET` unset every request is refused with a bare
401, so bounce handling is simply off until it is set and the endpoint is never open. The tempting
alternative — skip verification when unconfigured — turns a forgotten variable into an endpoint any
stranger can use to silence a store's mail. Verification is HMAC-SHA256 over
`${svix-id}.${svix-timestamp}.${raw body}` keyed with the base64 body of the secret, compared in
constant time against **every** `v1` entry of the space-separated header (Svix rotates by signing with
both for a while), with the `webhook-*` spelling accepted too and a timestamp more than five minutes
out in either direction refused as a replay. No `svix` or `standardwebhooks` dependency was added —
`node:crypto` does it. Answers: 401 for any signature/secret/timestamp failure, 400 for a body that
passed the signature but is not JSON, 200 `{received, ignored}` for an event type we do not act on or
a message id this platform never sent, 200 `{received, channel, suppressed}` on success, 500 so the
provider redelivers if applying it throws. Applying the same event twice changes nothing. Subscribe to
exactly `email.bounced` and `email.complained`; every other event is answered 200 and ignored.

**What suppresses:** only a bounce whose `data.bounce.type` is `Permanent`, and any complaint.
Transient (full mailbox, greylisting, autoresponder) and Undetermined bounces mark the delivery row
BOUNCED and suppress nobody, so a full inbox never costs a store a customer. The bounce arrives with
the provider's message id, joined against `NotificationDelivery.providerMessageId` and
`CampaignDelivery.providerMessageId`, and **the store is taken from that row** — so a suppression is
per store and one merchant's bounce never silences another's mail to the same address. Interaction
with the group-2 retention sweep, intended: once a `NotificationDelivery` row is swept, a late bounce
naming it is ignored.

Statuses now written in production: `NotificationDeliveryStatus` and `CampaignDeliveryStatus`
BOUNCED/COMPLAINED (the groundwork enum values are no longer unused), plus `EmailSuppression` rows
with reason BOUNCED, COMPLAINED or MANUAL. A hard bounce for an address already suppressed as
COMPLAINED **upgrades** that row to BOUNCED, keeping its original `createdAt`: the two reasons no
longer have the same effect, and a mailbox that has died outranks a spam report. New activity-log
actions: `email_bounced` and `email_complained`, written by the webhook, attributed to the app
"Email", and flagged critical whenever the event itself is final — a permanent bounce or a complaint —
whether or not this particular delivery was the one that created the suppression row; and
`email_suppression_removed`, written by staff. They land on the customer's timeline when the address
belongs to a known customer, otherwise on the store's activity log.

**Two documented exceptions to "the list stops everything".** The customer login code
(CUSTOMER_LOGIN_CODE) is sent even to a suppressed address, so a spam complaint cannot lock somebody
out of their own account. And a complaint *alone* does not stop the other `control: "always"` kinds —
the gift card email, the refund notice and the draft order invoice — because COMPLAINED means a
working mailbox pressed "spam", almost always on a campaign, while those three are the only place the
customer gets something they have already paid for. Treating the two reasons the same meant a customer
who reported a campaign and later bought a gift card was charged for a code that was never sent, with
nothing on any screen saying so. A permanent BOUNCED stops them too (there is nobody there to read
them), and so does a MANUAL entry, which is a person's own decision. Everything else — order
confirmations, shipping, cancellations, welcome, staff alerts and every campaign — is stopped by any
entry on the list.

Two merchant-facing screens. On the **customer page, Marketing card**, a suppressed address shows as
"No email is being sent to this address" with the reason and the date, and staff with
`customers:write` can lift it with "Allow email again". In **Settings › Notifications**, "Addresses
this store has stopped emailing" is the same list keyed on the address rather than the customer,
newest first, linking to the customer where there is one, with the same control behind
`settings:write`. The second screen exists because the address most likely to bounce in a working
store — the one the store's own staff alerts go to — belongs to no customer and so appears on no
customer's page; without it that suppression was invisible in the admin and could only be undone with
SQL.

Delivery-log behaviour worth a line: when an email names several addresses (a staff notification) and
only some are suppressed, it is still sent to the others, and the `NotificationDelivery` row keeps
every address it was addressed to in `recipient` while naming the dropped ones in its reason column —
"ops@shop.com was not emailed: The address bounced permanently…". Settings › Notifications shows that
under the SENT badge. The order timeline entry names only who actually received it.

`EMAIL_FROM_MARKETING` (optional) is the `From:` campaigns send from, falling back to `EMAIL_FROM`; it
must be on the same verified sending domain. The point is two reputations: bulk mail is opened less,
reported more and unsubscribed from, and sharing one address lets a campaign push order confirmations
into spam. Transactional mail (`fromHeader()` in `notifications/index.tsx`) stays on `EMAIL_FROM`.

**`media-url-rewrite`.** A file's public URL is computed once, at upload, and frozen into
`MediaFile.url`; nothing ever recomputed it, so every image uploaded under one driver broke the moment
`STORAGE_DRIVER` flipped. `scripts/rewrite-media-urls.ts` repairs the stored strings — dry run by
default, `--apply` to write, `--store=`, `--batch=`, `--examples=`, `--to-local`. It introduces no
environment variable, needs no dev server and no running app, and is idempotent: a second `--apply`
reports zero changes. The operator runbook is `docs/DEPLOY.md` §7; what belongs here is why each
decision was made.

**It moves no bytes.** It rewrites strings only, so a flip from local to s3 is two steps and doing
only this one turns a 404 at `/api/files/<key>` into a 404 at `<S3_PUBLIC_URL>/<key>` while the repair
reports success. The dry run prints the keys it will write, so it doubles as the list of objects that
must exist. It repairs `MediaFile.url` (recomputed from `storageKey`), `LineItem.imageUrl` and the six
theme JSON documents, where the logo, favicon and section images live as bare URL strings. Everything
that points at a file by id follows `MediaFile.url` through the relation and needs nothing. It
deliberately does not touch merchant-authored HTML or hand-typed links — the admin's editor has no
image node, so those exist only if someone posted HTML through the Admin API — nor audit records that
are meant to say what was true at the time (`Event.arguments`, `Job.payload`, webhook payloads,
`Cart.pricingSnapshot`), nor email already delivered, whose body is rendered at send time and never
stored.

Two refusals, both about the same failure. With `STORAGE_DRIVER=s3` and no `S3_PUBLIC_URL` it refuses
to run at all rather than rewriting every URL to a bare path. With the driver resolving to `local` it
refuses `--apply` unless `--to-local` is passed, because the CLI loads this repo's `.env.local` (which
pins `STORAGE_DRIVER=local`) and dotenv never overrides an exported variable — so an operator who
exported only `DATABASE_URL` would otherwise rewrite a production database's URLs back to
`/api/files/...` in one command. Every flag is strict for the same reason: `--store=` with no value
used to mean *every store*, `--apply=false` used to mean apply, and `--batch=abc` used to mean 200,
and each of those turns a narrow intention into a platform-wide write. The one value that is *not*
refused is a batch size above `MAX_BATCH` (1000): it is clamped, silently, because an oversized
transaction is a slower repair rather than a wider one. Both documents say "default 200, capped at
1000" rather than leaving an operator to wonder why `--batch=5000` behaved like 1000.

Two counts in the closing line mean "this wants a human". A `MediaFile` row whose URL does not name
its own `storageKey` — an import, a hand-edit, an external CDN — is left alone and reported. Separately
a derived value that still looks like one of this platform's objects (the key layout is always
`stores/<storeId>/<file>`) but sits under a base this run could not learn is counted as skipped: the
bases are learned from `MediaFile` rows that still exist, so a thumbnail whose media file was deleted
before an earlier bucket move cannot be repaired automatically. "0 to change" and "I did not recognise
these" are different answers, and only one of them wants a human.

**`docs-reconciliation`.** This appendix, the Roadmap entry above, the struck known-gap lines in
Appendices I, J, K, N, Q, S and T, a rewritten `docs/DEPLOY.md` and `README.md`, a `.env.example` that
names every variable the code reads, and `tests/unit/docs.test.ts`, which is the part that stops this
drifting again: it fails if `README.md` mentions `localhost:3000` or names a `src/app/…` path that
does not exist, if any of the four documents names a `tests/e2e/…` spec that is not on disk, if
`docs/DEPLOY.md` or `.env.example` claims Vercel sets `TRUSTED_PROXY_HEADERS`, or if a file under
`src/` reads a literal `process.env.NAME` that `.env.example` does not declare and a short, justified
allowlist does not excuse. The spec-path case was added after a review caught this appendix naming
the error-pages spec without its `alone-` prefix — the prefix that routes it to the serial
`chrome-alone` project, so the stale name also pointed a reader at the wrong way to run it. Exactly
the shape of drift prose cannot catch. (The case is why no document may write that stale path again,
this sentence included.) Three errors it
corrected rather than extended: the README's ports and
storefront path (3000 and `src/app/(storefront)/s/[store]`, neither of which has been true since Phase
0 — the dev server is 3210 and `src/proxy.ts` rewrites into `/sf/{mode}/{key}`); the
`TRUSTED_PROXY_HEADERS` sentence, which said Vercel sets the variable when in fact the code detects
Vercel itself and nothing sets that name, leaving a self-hoster behind a proxy to share one rate
window between every anonymous caller; and DEPLOY.md's Hobby-cron paragraph, which promised that
queued work "waits until the next request kicks the queue" — true for the Job queue, false for the
maintenance passes nothing but the cron route calls.

A second reading pass against the code caught one more class of error, the kind where a sentence is
*nearly* true: an instruction that cannot be followed as written. `README.md` said to switch
`EMAIL_TRANSPORT` to `smtp` and watch mail arrive in Mailpit, but `supabase/config.toml` ships
`[local_smtp]` with only the web UI on 54324 and `# smtp_port = 54325` commented out, so nothing is
listening where `src/server/email/index.ts` connects — the README and `.env.example` now carry the
uncomment-and-restart step that makes the sentence true. `.env.example` said `ROOT_DOMAIN` /
`NEXT_PUBLIC_ROOT_DOMAIN` were required as a pair "with neither name set", when `checkEnv()` reads
only `ROOT_DOMAIN` even though `src/lib/hosts.ts` would accept the public name alone; it now names
the one variable the check reads. It also said the seed writes "the password below", which is in
`prisma/seed.ts` and `README.md` and nowhere in `.env.example`. And both `docs/DEPLOY.md` and
`.env.example` called `S3_PUBLIC_URL` the *only* host `next/image` optimizes, where `next.config.ts`
keeps two unguarded local-Supabase patterns beside it — this appendix had it right and the other two
now agree with it.

### Known gaps, said out loud

Deferred with a reason, and none of them blocking:

- **`reconcile-counters`** — confirmed and unblocked, but a detector with no observed drift. Only
  `Customer.numberOfOrders/amountSpent`, `Discount.usageCount/totalSales`,
  `DiscountRedeemCode.usageCount` and `LineItem.fulfilledQuantity` genuinely accumulate by increment
  (`Collection.productsCount` is recomputed from source, and the payment half of `Order.total*` is
  re-derived by `recomputeOrder` on every write), and those writes share a transaction with their
  sources — so the drift source is a future code path that forgets a counter, not a crash. Next wave,
  beside `retention.ts`. Phase 7 stood it up as a build item and then dropped it, for the same reason
  sharpened: there is no drift path in `src/` today, and a pass of five raw recomputes that silently
  overwrites correct data when one is wrong is worse than no pass. See Appendix V.
- **Fulfillment scheduling and re-routing** — the other two thirds of the holds cluster. Nothing
  writes `FulfillmentOrder.fulfillAt`, so SCHEDULED is unreachable and two banners (the "Fulfillment
  is scheduled" one on the fulfill screen, the scheduled line on the card) are dead code; and a
  wrongly-routed fulfillment order cannot be moved to another location. The release path already
  honours `fulfillAt` — a release returns a shipment to SCHEDULED when the date is still ahead — and
  an integration test pins that against a hand-written date so the branch cannot rot before the screen
  exists. Postponed again in Phase 7 with a scoped v1 — re-routing alone, scheduling out — in
  Appendix V's Wave B list.
- **Signed direct-to-bucket uploads** — ~~`/api/upload` parses the whole multipart body before the size
  check and buffers it, so the advertised 25 MB limit is enforced after the body is accepted.~~ — the
  authorize-first half shipped in Phase 7 (Appendix V): the route takes its store handle from the query
  string, checks membership and `products:write`, and refuses an oversized `Content-Length` with 413,
  all before `request.formData()`. The presigned PUT **stays deferred**: `@aws-sdk/s3-request-presigner`
  is still not installed and the path is unexercised until real uploads start. The
  honest first step is checking the platform's own request-body ceiling before writing a number into
  docs, and that number is still unchecked — the claim at the top of this file is now flagged rather
  than replaced. The storage-URL rewrite
  shipped first because it is a one-way trap; this follows.
- ~~**Three-valued `CheckoutView.accountsEnabled`** — so the checkout page can say "required" rather
  than inferring it. UX polish on top of a server invariant that is now enforced.~~ — built in Phase 7,
  see Appendix V: the field is `CheckoutView.accounts` and carries the store's whole
  `CustomerAccountsSetting`, the storefront login says why it is asking, and logging out of a REQUIRED
  store's checkout asks first.
- **Dropping `JobType.METAFIELD_CLEANUP` and `BEST_SELLING_RECOMPUTE`** — a Postgres enum migration
  for zero behaviour change, and a dropped enum value is awkward to reverse. Both are recorded here as
  reserved values with no producer and no handler, **by design**. Phase 7 re-verified this and
  **refuted** the idea of revisiting it: both values are load-bearing test fixtures precisely because
  nothing else produces or handles them (see Appendix V).
- **Webhook DNS rebinding** — `url.ts` documents the residual TOCTOU itself, and the gap between
  `assertDeliverableUrl`'s resolve and `deliver.ts`'s fetch is real. The threat model does not hold
  today: registering an endpoint needs `settings:write` on a store, signup is invite-only, and there is
  no HTTP surface for it, so the only actors are the owner and staff the owner personally invited.
  Revisit the moment the owner invites staff with `settings:write` or sets `PLATFORM_SIGNUP_MODE` back
  to `open`. One correction for whoever builds it: `undici` is not installed and Node 24 exports no
  `undici` builtin, so Node's own `lookup` option does the job with no new dependency. Phase 7
  re-verified it and postponed it again (Appendix V), with one caveat handed back rather than hidden:
  `.env.example` ships `PLATFORM_SIGNUP_MODE=open` and `src/server/auth.ts` defaults to `open`, so
  invite-only is an operational step `docs/DEPLOY.md` tells the owner to take after their first login,
  not a property of the tree — the premise of this deferral becomes true at deploy time and is worth
  re-checking then.

Unverified, or true but unproven:

- **The report-only CSP has never seen a Stripe Payment Element.** It has been observed clean on the
  storefront and the admin login only; the one page that loads third-party script cannot be reached
  locally, because this checkout has empty Stripe keys. Whoever promotes the policy to enforcing must
  first watch a real Payment Element render with Stripe test keys and add whatever origins the reports
  name. The same caveat has stood since Phase 2 for the card path generally.
- **The sitemap is one flat document with no pagination and no cap.** The protocol rejects a file over
  50,000 URLs or 50 MB, and `getSitemapEntries` has no `take`, so a store past that limit would serve a
  file crawlers discard whole with nothing in any log. Recorded rather than built, deliberately: the
  fix is `generateSitemaps()` paging in ~40k chunks, which is the only supported way to split, and it
  should be built when a real catalogue approaches the limit. Path mode
  (`ROOT_DOMAIN/s/{handle}/sitemap.xml`) is not served at all, on purpose — production storefronts
  live on subdomains and connected domains, and path mode is the local convenience. Postponed again in
  Phase 7 (Appendix V), which adds one cheap thing to do if the file is ever opened for another
  reason: a `take` on each of the five `findMany` calls and a `console.warn` when one comes back full,
  so the day it matters is a log line rather than silence.
- **`src/instrumentation.ts` still has no `onRequestError`.** An uncaught server error is not logged
  with its digest anywhere, so the digest printed on the error page is currently the only way to
  correlate a user's report with a log line. `error-boundaries-and-404` wanted to add it and did not
  own that file. It is one function, and it closes the loop.
- **One loose end from the wave's production smoke that nobody closed.** The lead reported an unknown
  host rendering an empty body on a `next start` run, while the dev server streams the real "store
  unavailable" page for the same request. If that difference is real it is a UX defect, not an SEO
  one — every `notFound()` response already carries `<meta name="robots" content="noindex">` — and
  confirming it needs a `next start` run this wave was not allowed to make.
- **Follow-ups named by their own items, collected here so they are not lost:** ~~the refund screen
  should offer a location per shipment for a line that shipped from more than one place~~ — built in
  Phase 7, see Appendix V; ~~`Dispute` wants a `stripeCreatedAt` column so the card can say "Opened"
  rather than "Recorded"~~ — built in Phase 7, see Appendix V; `GiftCardHold`
  wants a `giftCardHoldId` on `GiftCardTransaction` so a release picks its own DEBIT rather than an
  interchangeable one; ~~the five remaining `mode: "insensitive"` equals-on-email lookups want the same
  raw-SQL fold the rest of the codebase now uses~~ — done in Phase 7, see Appendix V, and
  `grep -rn 'email: { equals' src/ --exclude-dir=generated` now returns nothing; and the ~190 PRODUCT
  activity-log rows pointing at deleted products are dead links whose sweep is a decision nobody has
  made.

## Appendix V — Phase 7 as built: the backlog, wave A

Every wave before this one left a paper trail: known-gap lists, follow-ups named by their own items,
deferrals with reasons. Forty of those entries were collected and then **re-verified against the code
as it stands today** rather than against the note that recorded them — because a backlog item is a
claim about a tree that has moved since, and several of these were written before Phase 6 changed the
files underneath them. The verification found eighteen still standing, twenty real but not worth a
slot — each carrying a v1 its verifier carved, so the next wave starts from the repo and not from
anybody's memory — and two that were not gaps at all.

Wave A builds seventeen of the eighteen: one groundwork commit, then twelve work items over three
parallel groups, then this document. `reconcile-counters` is the one standing item dropped, and the
reason is in the closing list. Nothing here is a feature the roadmap promised and skipped; as in
Phase 6, every item was something the app already claimed — in a screen, a comment or a doc — and did
not do.

**No environment variable came out of this wave.** `.env.example`, `README.md` and `docs/DEPLOY.md`
are untouched, and `tests/unit/docs.test.ts`'s env scan needed nothing. Neither did anything else the
deployment has to know about: no new enum value, no `JobType`, no `NotificationKind`, no maintenance
pass, no cron response key and no webhook topic. The whole wave's schema change is **one nullable
column** in **one migration**, and its only new public vocabulary is the `marketing` permission.

Four rules came out of it that are worth more than any single item, and each is stated once here so
it is not restated differently somewhere else:

1. **An address is compared with `=` on `lower("email")`, never with ILIKE.** Prisma's
   `mode: "insensitive"` compiles to ILIKE, which reads `_` and `%` in the *caller's own* address as
   wildcards — it is a pattern match, not an equality test. Appendix U said "do not reintroduce it on
   an authorization decision"; this wave found that one of the five surviving uses **was** an
   authorization decision. `grep -rn 'email: { equals' src/ --exclude-dir=generated` now returns
   nothing, and that is the check a future reader can run.
2. **A page gate names exactly one permission resource.** Better Auth ANDs a multi-resource request
   *within* a role and only ORs *across* the roles a member holds, while the sidebar answers from
   this codebase's own `resolvePermissions`, a union across roles keyed on one resource per entry. A
   gate naming two resources can therefore refuse somebody the sidebar has just offered the link to.
3. **Marketing follows `customers:write`.** That is the rule the permission migration implements and
   the rule every gate has to agree with; a gate that let a `customers:read`-only role reach a
   campaign screen would be a disagreement with the migration, not a detail.
4. **Redaction leaves staff alerts their own recipients.** The store's record of which of its own
   people were told about this person's orders was never the person's data, and erasing it is not
   what the dialog promises.

### Groundwork — one migration, one vocabulary, one helper

**One migration, not three.** `prisma/migrations/20260919090000_phase7_groundwork/migration.sql`
carries `ALTER TABLE "Dispute" ADD COLUMN "stripeCreatedAt" TIMESTAMP(3);` and, appended by hand, the
data-only merge that adds `"marketing":["read","write"]` to every custom `organizationRole` whose
stored JSON already grants `customers:write`. After it landed, `prisma/` was closed for the wave.

**The data half is worth its own paragraph, because the plan drafted it as one `UPDATE` and one
`UPDATE` is wrong.** `organizationRole.permission` is a plain text column holding Better Auth's JSON
and nothing in the database constrains it to parse — `parseStoredPermission` returns `{}` for a value
it cannot read, and the roles suite pins that with a role whose permission is the literal `{not json`.
A bare `WHERE permission::jsonb ? 'customers'` casts every row, so one such row raises `22P02` and
rolls the whole file back, taking the `Dispute` column with it. Postgres does not guarantee
AND-operand evaluation order either, so an `IS JSON OBJECT` guard in the same `WHERE` is not sound,
and `IS JSON` needs Postgres 16+, which nothing in `docs/DEPLOY.md` pins. What shipped is a `DO`
block that casts one row at a time under an exception handler. It catches both
`invalid_text_representation` (22P02) and `untranslatable_character` (22P05), so a permission that is
valid JSON but not representable as `jsonb` is skipped with a `NOTICE` instead of aborting the file;
it screens valid-but-non-object JSON with `jsonb_typeof(...) = 'object'`; it requires `customers` to
be an **array** containing `"write"`, because `jsonb`'s `?` also matches a scalar string and
`{"customers":"write"}` grants nothing in the app; and it **never touches a role that already carries
a `marketing` key**, so the file is a true fixed point and a replay after a merchant narrows a role to
`marketing:["read"]` does not hand write back. Proved on ten throwaway rows, run twice inside a
rolled-back transaction: only the `customers:[read,write]` role gained marketing, and the narrowed
role, the scalar spelling, non-JSON, empty, array, null and NUL-escape rows were all left
byte-identical.

Matched rows **are** re-serialized: the merge assigns `(parsed || '…')::jsonb::text`, so a row that
went in as `{"customers":["read","write"]}` comes back as canonical `jsonb` text — a space after every
colon and comma, keys re-ordered by length then bytes. Harmless, because `JSON.parse` is indifferent
and `normalizeMatrix` re-orders by `STAFF_RESOURCES` on the way out, and the roles suite now pins both
spellings reading back identically. Recorded so nobody believes the column preserves the byte layout a
writer sent.

**The vocabulary had to land in the same commit.** `normalizeMatrix` drops any resource not in
`STAFF_RESOURCES`, so a row this migration wrote and then read by code without `marketing` in that
array would be silently discarded the next time anyone saved the role. `marketing` joins `statement`,
`everything` (which owner and admin spread) and the `staff` built-in role, and deliberately **not**
`limited`, which holds no `customers:["write"]`. It is the **ninth** entry of `STAFF_RESOURCES` and
was appended rather than inserted beside `customers`, so no existing role's `summarizeMatrix` string
moves. Its Settings › Roles label is "Marketing — Email campaigns to your subscribers", and the staff
role's merchant-facing description now ends "…content, analytics and email campaigns. No settings or
staff access." `select count(*) from "organizationRole"` on localhost:5433 is 0, so the `UPDATE` is a
no-op on this machine and the group-1 integration case is what proves it.

`src/server/modules/api-tokens/scopes.ts` was deliberately **not** touched: `SCOPE_RESOURCES` stays
the three-item allowlist (`products`, `orders`, `customers`), because the Admin API has no campaign
endpoint and a scope with nothing behind it is a lie.

**`Dispute.stripeCreatedAt` is nullable on purpose twice over** — rows written before the column
existed have no answer, and a payload that omits Stripe's `created` must not erase one already
stored. `@@index([storeId, createdAt(sort: Desc)])` is deliberately **not** re-pointed at it: it
orders the merchant's own record of when this app learned of the dispute, which is still the right key
for that screen, and the schema now carries a comment saying so.

**One shared helper, written once so no builder invented a second spelling.**
`findCustomerIdByEmail(client, storeId, email)` in `src/server/modules/customers/consent.ts` is
`normalizeEmail()` plus `$queryRaw` on `lower("email")` — the expression the partial unique
`Customer_storeId_email_lower_key` is built on — with the client first so a caller already inside a
transaction passes its own `tx`. It did not arrive with no call sites: it was **extracted** from two
existing copies of the same query, `findOrCreateCustomer` (`orders/core.ts`, which re-reads the full
row by id afterwards) and `customerIdForEmail` (`notifications/suppression.ts`), and both now delegate
to it. Neither was ever on Appendix U's ILIKE list; both already compared `lower("email")` in raw SQL,
and what changed is only that they stopped each keeping a copy.

The tripwire is the part worth documenting rather than the helper.
`tests/unit/customers/email-lookup.test.ts` fails if any file under `src/` outside a short allowlist
contains both `FROM "Customer"` and `lower("email") = ${`, and a second case fails if an allowlist
entry carries no written reason. The allowlist is two entries: `consent.ts` (the helper) and
`customers/mutations.ts`, whose `assertUniqueContact` asks a *different* question — "is there
ANOTHER customer with this address" (`"id" <> $n`) — before a write. It deliberately ignores
`lower("email") = ANY(...)` (suppression reads a whole page of addresses at once) and `lower("email")`
against other tables — `DiscountUsage`, `Review`, Better Auth's `user` — which are different questions
about different rows. Same shape as `tests/unit/docs.test.ts`: a promise in prose turned into
something that can fail.

### Group 1 — addresses compared exactly, marketing as its own right

**`email-fold-lookups`.** The five remaining `mode: "insensitive"` equals-on-email lookups are gone,
rewired to `findCustomerIdByEmail` or, where the table is not `Customer`, to their own `$queryRaw`
folding both sides.

**The one that mattered was an authorization decision.** `resolveCustomer`
(`customer-accounts/session.ts`) proves `user.emailVerified` and then links the session's user to the
matched customer row — so a shopper who verified `j_hn@example.com` was handed `john@example.com`'s
customer record, orders and addresses, and non-deterministically at that, since the `findFirst` had no
`orderBy`. The other four are a merchant's draft order attaching the wrong customer (with their phone
and tax exemption), a login-code delivery filed under the wrong person, and the two fail-closed
`appliesOncePerCustomer` reads, whose symptom was a buyer wrongly told a discount "can only be used
once per customer".

Two decisions recorded rather than left implicit. The two once-per-customer reads look at
`DiscountUsage`, not `Customer`, so they needed their own query — and `DiscountUsage.@@index([discountId, email])`
will not serve a `lower()` predicate, so both now scan the usage rows of the candidate discounts.
Taken deliberately: acceptable at this scale, and deliberately **not** a second functional index.
`DiscountUsage.email` is written from `Order.email` rather than normalized on the column, so both
reads fold both sides; renaming or backfilling that column stays out of scope. And `orders/place.ts`'s
read is now scoped by `"storeId"` in SQL as well as by discount id — the Prisma version was scoped
only through the store-scoped discount, so this is no behaviour change, just the house rule made
explicit.

The surviving `mode: "insensitive"` uses in `src/` are `contains` search boxes and equality on
non-email fields (profile, tax and segment titles, a gift card's last characters) — deliberately out
of scope. The contract block above `priceCart` in `src/lib/commerce/discounts.ts` now states the rule
too, so it is written at the contract as well as at the call sites.

**`marketing-permission-gates`.** Every campaign surface is gated on `marketing` and **nothing else**:
read surfaces (Marketing, the campaign list, one campaign, the preview and audience-count actions) on
`{ marketing: ["read"] }`, write surfaces (New campaign, the shared `writer()` behind every campaign
mutation, and the two block-picker searches) on `{ marketing: ["write"] }`. A `customers: ["read"]`
rider was written and then removed, for rule 2 above. Before this wave every page gate in the tree
named exactly one resource; the only two-resource checks were the gift-card `canPickCustomers` probe
and its matching action, which spend an identical permission object on both sides and so cannot
diverge. `tests/unit/marketing/permission-gates.test.ts` pins it: every gate's resource list must
equal the `adminNav` Marketing entry's single resource.

What changes hands: a member whose only customers right is read — the built-in `limited` role and any
custom role shaped like it — can no longer open Marketing or the campaign list, and the entry is gone
from their sidebar. They never held the right to send. And **editing a customer and mailing every
customer are no longer the same right**: `customers:write` alone can no longer write, schedule or send
a campaign. A custom role in that state is one written *after* this change with the Marketing box
unticked, because the groundwork migration granted `marketing` to every pre-existing row holding
`customers:write` — which `tests/integration/campaigns.test.ts` proves by running that migration's own
`DO` block against real rows. It runs it inside a transaction it rolls back: the statement is
unscoped by design (and the test asserts that), but localhost:5433 is shared with the dev server and
with Playwright, and `tests/e2e/staff-permissions.spec.ts` creates a custom role of its own through
the UI, so rewriting somebody else's row and leaving it rewritten would be this suite reaching outside
its own store.

Activity log: a `campaign_*` STORE event now asks for `marketing` instead of `settings`, through a
one-entry `STORE_ACTION_RESOURCES` table, so the log stops offering a link the page would redirect
away from. No enum value was needed. Every other subject and every other STORE prefix is unchanged —
themes, pages, blogs and redirects stay on `settings`, deliberately: re-gating them on `content` would
take away links people have today. The activity page's own `settings: ["read"]` gate is unchanged, so
a customers-only member still sees no activity log at all; the fix is the link, not the page.

**`part-payments-and-upload-gate`.** "Mark as paid" takes an amount. `markAsPaid` gained an optional
fourth argument (integer minor units; `null` means the whole outstanding balance). A part payment
writes its own SUCCESS manual SALE, leaves the PENDING manual SALE open holding exactly the remainder
— so the buyer's order-status page and the confirmation email keep showing the manual payment
instructions for what is left — lands the order on `PARTIALLY_PAID`, and does **not** release an
`AWAITING_PAYMENT` fulfillment hold. Only the payment that clears the balance does. The timeline
message names the remainder. `orders/paid` is unaffected: `emitOrderTransition` fires `ORDERS_PAID`
only on the transition into PAID, which a part payment does not make. `canMarkAsPaid` also holds for
a `PARTIALLY_PAID` order.

The dialog decision is the part that took care. An untouched dialog sends `null`, and only a number
the merchant typed is sent. The rendered balance is a snapshot; a number taken from it *and a message
chosen from it* could tell the merchant the order was settled while the service, reading the truth
under its lock, correctly recorded a part payment and left money owing. That decision lives in the
pure `markAsPaidRequest`
(`src/app/(platform)/store/[handle]/orders/[id]/_components/mark-as-paid.ts`), its own module because
`order-view.ts` is `server-only` and `payment-card.tsx` is a client component.

Accepted corner case, matching what the codebase already tolerates for a cancelled unpaid order: if an
order edit later takes every item off a partly paid order, its PENDING manual row survives at the old
remainder, because `recomputeOrder` only voids a moot pending row when nothing at all was received.

`/api/upload` changed shape: the store handle is now a **query parameter**
(`POST /api/upload?store={handle}`), not a form field, and that is the whole point — the route has to
know who is asking before it reads a byte. It checks membership and `products:write`, then refuses an
oversized `Content-Length` with 413, both from the request line and headers alone, **before**
`request.formData()`. The header guard is `declared > MAX_BYTES + ENVELOPE_SLACK` with
`ENVELOPE_SLACK = 4096` (both exported from the route): `Content-Length` measures the whole multipart
body — boundary, `Content-Disposition` with the filename, `Content-Type`, the CRLFs — so comparing it
against the file's own limit refused a file of exactly 25 MB with the message "File is larger than
25 MB". `file.size > MAX_BYTES` after the parse remains the exact, authoritative limit and the backstop
for chunked requests, which declare no length at all. **No new byte figure was written into any doc**,
and the sentence at the top of this file claiming Vercel accepts 100 MB bodies is now flagged as
unverified rather than replaced with a second unchecked number.

**`redaction-leftovers`.** Redaction reaches two more copies of the address. `DiscountUsage.email` is
cleared — the one of the two that nothing displays. And on `NotificationDelivery`, the **recipient** is
emptied on every delivery that names the customer **except the staff-audience kinds**
(`STAFF_NEW_ORDER`, `STAFF_NEW_REVIEW`, `STAFF_PAYMENT_FAILED`, read off `NOTIFICATIONS`' `audience`
in `notifications/catalog.ts`). Those three carry the *buyer's* `customerId` while addressing the
store's own notification recipients — in the local database as this was written, 799 of 838
`STAFF_NEW_ORDER` rows carry a `customerId`, and every one of the 710 that join an order has a
recipient that is not the buyer's address — so blanking them would have erased the store's record of
which of its own people were told about this person's orders. That is rule 4, and it is data that was
never the person's.

Redaction also rewrites the **subject** of every delivery that names the customer, replacing their
address with `[redacted]`. The staff alert's default subject interpolates `{{customer_email}}`
("Order #1001 placed by ada@example.com") and Settings › Notifications draws the subject one line
above the recipient, so without this the address was still on screen after an erasure — 802 of those
838 `STAFF_NEW_ORDER` rows hold one. The match is a case-insensitive **literal**
`indexOf` replace (`withoutAddress` in `customers/mutations.ts`), never a regex or an ILIKE built from
the address, so `_` and `%` in a local part stay ordinary characters. Said as one sentence: **the
address goes from the recipient of every customer-audience delivery and from the subject of every
delivery that names them; a staff alert keeps its own recipient.** Settings › Notifications draws the
recipient column, so that cell now renders the same `|| "Redacted"` placeholder the campaign report
uses.

The orders, returns and draft-order lists now name a buyer by the **order's or draft's own email**
when the customer row has no name and no address left — which the order detail page has always done.
"No customer" now appears only for a row that truly has neither.

Redaction limits, unchanged and restated so they are not rediscovered: `NotificationDelivery` is
matched by `customerId`, so a delivery the notifications module could not attach to anybody — a
guest's abandoned-checkout mail — keeps its recipient until the 90-day retention sweep deletes the
row. A notification prepared *after* a redaction still writes a SUPPRESSED delivery whose recipient is
`Order.email`, the address the order was placed with, which redaction keeps on purpose as the record
of the sale. And `appliesOncePerCustomer` re-checks lose their email half after a redaction: the
`customerId` half still holds for a signed-in buyer, but a guest could redeem a once-per-customer code
a second time. Keeping the address to enforce a discount limit is keeping the address.

### Group 2 — a gift card for somebody else, restocks where they shipped from

**`gift-card-recipient-delivery`.** A buyer can address a gift card to another person. On a product
with `isGiftCard` the storefront product page offers "Send this gift card to someone else" plus the
recipient's email (required), their name and a message. Those three ride
`CartLine.attributes`/`attributesKey` through the price freeze into `LineItem.customAttributes`, and
`issueGiftCardsForOrder` hands them to `issueGiftCard`, which writes `GiftCard.recipientEmail`,
`recipientPreferredName` and `recipientMessage`. **Nothing downstream changed**: the mailer has
resolved `payload.to || card.recipientEmail || card.customer?.email || card.order?.email` and printed
the sender's message since Phase 6. No schema change, no migration, no environment variable — every
column already existed, and `attributesKey` had been `""` on every row since Phase 2 and is written
for the first time.

The attribute keys are buyer-facing labels, printed as they stand wherever custom attributes are
shown: "Recipient email", "Recipient name", "Gift message". They live in
`src/server/modules/cart/attributes.ts` with the shape, the identity rule and the recipient schema — a
`"use server"` module may only export async functions, so the schema could not stay in
`src/storefront/actions.ts` and still be reachable by a test.

**`attributesKey` is a sha256 hex of the key-sorted `(key, value)` pairs, and exactly `""` when a line
carries none.** So a plain cart is byte-identical to what it was, while the
`(cartId, variantId, attributesKey)` unique keeps two recipients as two lines instead of merging them
and losing one. Order is not identity — the same recipient typed in a different order is the same line
— but the *stored* array keeps the form's order, because that is what gets printed. The frozen
snapshot's per-line `customAttributes` is `undefined`, never `[]`, when a line has none:
`canonicalJson` drops undefined keys but keeps empty arrays, so `hashSnapshot` for a cart with no
attributes is byte-identical to before the field existed and **no PaymentIntent frozen across the
deploy is retired**. An integration case pins that.

The buyer-typed recipient address is trimmed, lower-cased and capped at 254 *before* it is validated,
unlike the staff-facing `issueGiftCardSchema`. Two reasons worth recording: pasting an address out of
a mail client brings a trailing space, and a bare `z.email` would tell the buyer their good address is
invalid; and `GiftCard.recipientEmail` is compared with `Order.email` by exact string when the mailer
decides whether an erased buyer is being written to, so a card addressed to `Sam@Example.com` by a
buyer checking out as `sam@example.com` would be an address that is theirs and yet not string-equal.
`giftCardRecipientAttributes` folds again, so a future cart route that skips the schema cannot store a
case variant either.

Attributes are accepted **only on a gift card product** — `addToCart` refuses the rest with "This
product can't be sent to someone else" — so the rule covers the two Storefront HTTP API cart routes
and not just the storefront form. The reason that guard was originally given, "a gift card is never
tracked", turned out to be a creation-time default rather than an invariant (the ordinary product
editor will happily tick Track quantity on a gift card product), so **the stock check no longer rests
on it**: `assertSellable` now sums the cart's *other* lines for the same variant before comparing
against the limit. That is what attributes made necessary — before them the
`(cartId, variantId, attributesKey)` unique meant the per-line check *was* the whole-cart check. The
sum is only asked for when the variant is limited, so the untracked path pays nothing for it.

Two screens that promised something else were corrected, on the same rule as the redaction dialog —
a screen promises exactly what happens. The admin's Gift card products card now reads "…becomes a gift
card, emailed once the order is paid to the buyer — or to whoever they addressed it to." And the
order timeline's `gift_cards_issued` entry ends in "the recipient" / "their recipients" / "the
customer" / "the customer and the named recipient(s)", counting recipients by **distinct address**
rather than by card, so a quantity-2 line bought for one person reads "the recipient" rather than
inventing a second one.

Redaction is unchanged here and was already correct: the erasure is the buyer's, so a card bought for
a third party still sends, because `notifications/index.tsx` checks the *resolved* address and a
recipient's address is never the redacted buyer's `Order.email`.

Limits of the v1, stated as limits rather than gaps. **"Send on a date" is not built**:
`GiftCard.sendNotificationAt` stays unwritten and no cron claimant reads it — writing the column
without a claimant would put a promise on the product page that nothing keeps. One recipient per cart
line, so quantity 2 sends two identical cards to one person and buying for two people is adding the
product twice. A purchased card's recipient cannot be edited after issue. The draft-order and
admin-placement paths keep today's behaviour and take no recipient. And one with a named cost: **no
surface renders the recipient.** `getCart`'s line map does not return `attributes`, so the drawer, the
cart page, checkout and the Storefront API cart response all show two gift lines as two identical
rows, and a buyer who removes one cannot tell which recipient they just deleted, before or after; on
the merchant side the recipient is recoverable only by opening each issued gift card. The follow-up is
to surface `attributes` through `getCart`'s line map into the drawer and the cart row.

The stale comment in `checkout/snapshot.ts`'s `assertReadyToPay` is fixed: it claimed nothing unlinks
the cart when a buyer logs out, which Phase 6's `unlinkCartOnLogout` made untrue. The guard is still
the narrower "this cart is linked to a customer", and still the belt rather than the session check.

**`refund-restock-per-shipment`.** A refund restocks already-shipped units **where each parcel shipped
from**. An explicit location on the refund still wins and sends every unit there, checked against the
store's own locations as before. With no location chosen, the line's SUCCESS fulfillments are walked
oldest first, skipping the shipped units earlier refunds already took, and one inventory movement per
location is written in location-id order, under the shared stock lock. Unfulfilled units are
unchanged: they go back to their own fulfillment order's location.

The attribution is the same walk the order page's Fulfillments card already used to strike refunded
units off a shipment, now pure helpers in `src/lib/commerce/returns.ts` — `takeFromShipments()` with
`byShipmentAge`, plus `shipmentLocations()` for the per-shelf collapse — called by `buildOrderView`,
`createRefund` **and** the refund screen. That is the point of the refactor: a screen and a ledger with
their own copies would disagree the first time one of them was edited.

`RefundLineItem.locationId` stays null for a split restock — no single location is the answer, the
parcels decided — and still records the location when the merchant picked one. On the screen, a line
that shipped from more than one location is no longer pre-seeded with one location and gets no
dropdown; it reads "back to where each parcel shipped from: Warehouse (2)". Those counts are **this
refund's** units — the draft quantity above `unfulfilled`, taken from the parcels in the order
`createRefund` takes them and then collapsed per shelf — not the parcels' whole outstanding contents,
which would name a location that is going to get nothing. A line with one shipping location keeps the
existing select, now seeded from the parcel's own location rather than the first fulfillment order's.
Out of v1 deliberately: a per-parcel dropdown letting the merchant send parcel 1 to A and parcel 2 to
B, and any change to unfulfilled units.

Units a return received and put back at its own receipt location stay out of this pool
(`restockableFulfilledUnits`); the split attributes only units refunds have taken, which is exactly
what the order page shows. A restock never loses units: when the line's fulfillment rows cannot account
for the units being restocked, the remainder goes to the oldest parcel's location, else the fulfillment
order's — and it is worth recording honestly that **no caller reaches that branch today**, because
`fromFulfilled` is capped at `restockableFulfilledUnits` and `sum(SUCCESS parcels) === fulfilledQuantity`
is maintained in one transaction at both ends. It is belt and braces, and the code says so rather than
implying a live case. One exported-signature change worth a reviewer's eye: `toRefundState` now takes
the loaded order *without* the new `fulfillmentLineItems` join, so order editing's smaller include
still compiles without a second query.

**`coverage-analytics-and-review-action`.** Two things that were only argued are now tested.
`tests/integration/analytics.test.ts` runs a real `editOrder` — one addition, one removal — and
re-runs the dashboard-vs-reference identities plus a per-half delta check, which closes Appendix Q's
own admission that "that is reasoning, not coverage". The reporting-period quirk stays exactly as
Appendix Q documents it and is now pinned **per bucket**, not per range: the added line's gross lands
in the order's own day (2026-09-03) and the removal's money in the refund's (2026-09-05), each day
asserted to carry none of the other kind of row and the chart's 2026-09-05 point asserted negative.
The whole-range identities beside them cannot see this, which is why the per-bucket reads exist. The
case that makes it bite is the tax one: a tax line the added item never got is invisible to **both**
the analytics SQL and the reference implementation, because each reads `TaxLine` by its `orderId`, so
the tax delta is asserted explicitly rather than folded into an identity.

`tests/integration/review-action.test.ts` pins the **order** of `submitProductReviewAction`'s five
gates, which is the security property of the storefront's one anonymous write path. The individual
gates were already tested at their sources; what is new is that a refactor moving the bot checks below
`consume()` now turns a test red. The fifth gate is pinned with a forged reviewer: the happy-path
submission carries a real `customerId` of the store, which the schema strips today and a form-trusting
refactor would write. The backlog's stated blocker for this item — "a Next request scope (`headers()`,
`cookies()`) that this repo has no harness for" — was **stale as of Phase 6** and is recorded as
resolved: `next/headers` and `@/server/auth` are stubbed the way
`tests/integration/customer-logout.test.ts` does it, and the two `"use cache"` reads the way
`tests/integration/storefront-search.test.ts` does.

One testing note that generalises beyond this item: `ApiRateWindow` is not store-scoped, a window row
outlives the minute it counted, and the dev server on :3210 and the Playwright suite write the same
`reviews:*` keys. So an integration suite asserting on rate-limit rows must name its own keys, both
for the assertions and for the sweep — this one deletes an explicit `in` list (its store key plus every
address in the TEST-NET-3 block every case posts from) and never a `startsWith` prefix, because
deleting somebody else's window is how another worker's spec passes for the wrong reason.

Deliberately still uncovered, with the reasons: the four admin review actions and the two campaign
picker searches (each is one `requireStore(...)` line whose permission algebra is unit-tested at its
source and exercised end to end in `tests/e2e/staff-permissions.spec.ts`), and
`sendTestCampaignAction`, which takes no recipient argument — the address is `session.user.email` — and
whose landing place `tests/e2e/marketing-campaigns.spec.ts` already asserts.

**`e2e-hygiene`.** The nine heaviest mail-writing specs now prune their own mail from `test.afterAll`
(`sweepDevMail(startedAt, isOurs)`, joining `tests/e2e/verify-email.spec.ts`, which already did), and
`tests/unit/docs.test.ts` grew a third scan family: every file under `tests/e2e` naming `.data/mail`
must also contain a `sweepDevMail(` **call** — the call, not the bare name, because an orphaned import
left by a deleted `afterAll` would satisfy the name and go on reporting green — plus a guard case that
the scan still finds readers, and a case that no file under `tests/e2e` contains `test.skip(`.

**What is true after the change is not "the directory stops growing", and the appendix says so rather
than glossing it.** Two residues remain. `owner@example.com` is the single largest family on disk —
900 of the 6,074 files now there — because the seeded demo owner receives the staff copy of every
order any spec places in the demo store; `tests/e2e/settings-notifications.spec.ts` deliberately
excludes that address, since a developer's own demo-store mail lands there too, and nothing else picks
it up, so it is knowingly never swept. And `tests/e2e/checkout-manual.spec.ts`,
`tests/e2e/customer-accounts.spec.ts` and `tests/e2e/orders-drafts.spec.ts` build the path as
`path.join(process.cwd(), ".data", "mail")` and so are invisible to the scan: they read the directory,
still do not sweep, and account for roughly 550 files. The historical bulk — 3,131 files from
`tests/integration/campaigns.test.ts` — is already swept at its source, so that is pre-existing litter
rather than ongoing growth. The follow-up is one `afterAll` each plus widening the scan's pattern to
`/\.data["\s,]+mail/`, and the test's own comment records that.

The sweep contract, stated once: **the predicate is always on the recipient**, and `since` is only a
cheap filename pre-filter, because the dev server and a second Playwright worker write into the same
directory in the same window. The file transport is deliberately **not** capped or pruned — that would
delete mail a developer is reading — and the files already on disk are deliberately left for the
developer to remove. `orders-fulfill` sweeps `buyer@example.com`, which is also
`scripts/create-test-order.ts`'s default address, so `orders-detail`'s and `orders-refund`'s
confirmations go with it; neither of those specs ever reads mail.

`tests/e2e/settings-policies.spec.ts` no longer contains the repo's one skipped Playwright case. Its
`beforeAll` captures and deletes the demo store's `CONTACT_INFORMATION` policy row (`defaultPolicies()`
never writes one, so on a seeded database there is nothing to delete) and its `afterAll` restores
whatever was found by **delete-then-insert**, title and body together — an update alone could not put
the row back after a case that failed before its first save. Existence is probed on the row's id, not
on a truthy title, because `ShopPolicy.title` is a non-null `String` with no default and a hand-written
row may carry `""`. This is the only spec in the suite that mutates a seeded row it did not create,
and the file's header now says the consequence: **a run killed between `beforeAll` and `afterAll`
loses a hand-written contact policy on the demo store.**

### Group 3 — fewer promises the app does not keep

**`settings-placeholder-entries`.** Settings has no **Plan** and no **Billing** row any more, and the
routes behind them are gone: this platform bills nobody, so those were two promises to charge a
merchant on a system with no billing. Settings has no **Languages** row either, for the reason
Appendix I's left-out list already gives — translations are out by design. The row was deleted rather
than reworded, because a reworded row still goes nowhere and would need its own explanation on screen.

Four placeholder routes are deleted with them —
`settings/[...rest]/page.tsx`, `content/[...rest]/page.tsx`, `online-store/[...rest]/page.tsx` and
`[handle]/[...section]/page.tsx` — together with `src/components/admin/coming-soon.tsx`, whose only
importers were the first three. **An unrouted admin URL such as a typed `/store/demo/settings/plan`
now gets the real 404** from `src/app/global-not-found.tsx` instead of "Plan is coming in Phase 5".

The guard is a new `tests/unit/admin-nav.test.ts`: it walks every href in `adminNav` and
`salesChannels` (children included), in `settingsSections`, **and the two hrefs the sidebar renders
from outside those arrays — `settingsNav.href` and `STAFF_SETTINGS_HREF`** — and fails unless each
resolves to a directory containing `page.tsx`. The two loose ones are why the case is worth its
length: `settings-nav.tsx` swaps `settingsNav.href` for `STAFF_SETTINGS_HREF` for a staff-only member,
and both resolve today only because `settingsSections` independently lists `""` and `"/users"`, so an
edit to either alone would 404 a staff member's only route into Settings with nothing to catch it. A
second case asserts that no file under `src/` contains the string "is coming in Phase". It is a source
scan in the style of `tests/unit/docs.test.ts` and needs no database.

**`dispute-stripe-created-at`.** The order page says "Opened <date>" from Stripe's own `created`, and
"Recorded <date>" only when no Stripe date ever reached us. The update half of the upsert is
`stripeCreatedAt: openedAt ?? undefined` — the same never-erase rule `stripeChargeId` and
`stripePaymentIntentId` already follow — so a later event, or a replay from
`runStripeEventMaintenance`, that omits `created` cannot blank the date the first one gave us; the
create half writes `openedAt` straight, null included.

**Nothing is backfilled**, and a backfill would be partial by construction, because the retention
sweep deletes PROCESSED `StripeWebhookEvent` rows at 30 days (and this store has no disputes anyway).
But a pre-column row does not keep its null for ever: `Stripe.Dispute.created` is a required number,
so the next `charge.dispute.updated` or `.closed` for that dispute fills the column and the card
switches from "Recorded" to "Opened". Only a dispute that never transitions again keeps "Recorded"
for ever.

View-model change, if anything else names the shape: `DisputeView.recordedLabel` is gone, replaced by
`dateKind: "OPENED" | "RECORDED"` plus `dateLabel`, computed from `stripeCreatedAt ?? createdAt`. The
word the card prints in front of `dateLabel` comes from `DISPUTE_DATE_PREFIX` in the same `types.ts`
(`{ OPENED: "Opened", RECORDED: "Recorded" }`) rather than a ternary in the JSX — **this repo renders
no components under Vitest**, so a literal that exists only inside `DisputeNotice` could be inverted
with every suite still green. `tests/integration/stripe-webhook.test.ts` reads both entries through
the view it just built.

**`duplicate-campaign`.** This is the honest v1 of the backlog's "marketing automation and tracking"
cluster: a campaign can be duplicated into a new draft, and that is all. `duplicateCampaign(storeId,
campaignId, userId)` copies title (as "Copy of <title>"), subject, preheader, `bodyHtml`,
audience/`segmentId` and block/`productId`/`collectionId`. It **never** copies status (the copy is
DRAFT), `scheduledAt`, `startedAt`, `finishedAt`, `cancelledAt`, `sendCursor`, `audienceSize`, the
three counts, or the delivery log — which stays the single record of who the source campaign reached.
The action is gated on `marketing:write` like every other campaign write.

It re-validates through the create path (`campaignDraftSchema`, then `assertReferencesBelong`), so a
campaign whose segment, product or collection has since been deleted — nulled by `SET NULL` while
`audience`/`block` still name it — is refused rather than copied into a draft nothing can send. The
refusal carries the schema's own wording in `fieldErrors` for any caller that has that field on
screen, but its `message`, which is the whole of what the Duplicate toast shows, is this path's own:
"The segment this campaign went to has been deleted, so there is nobody to copy it to. Write a new
campaign instead." Duplicate is pressed from a list row or a finished report, where "Choose the segment
this campaign goes to" would be an instruction about a field that is not on the screen.

`copyOfTitle()` clamps by **UTF-16 code unit**, because the schema's own `.max()` does — a code-point
clamp could hand it a 121-unit title and have the copy refused for being too long — and then drops a
trailing lone high surrogate, so a title ending in an emoji clamps one unit short instead of being
stored with a replacement character. One new activity action string, `campaign_duplicated`, and no
enum value: `Event.action` is a string, and the `campaign` prefix already routes to
`/marketing/campaigns` and maps to the `marketing` resource.

Surfaces: a Duplicate button on the campaign report's action row — offered at every status the report
renders, SENDING, SENT and CANCELLED, because a copy says nothing about the send — and a Duplicate row
action on the list. Both only for `marketing:write`. `CampaignsTable` is a plain synchronous server
component and takes `canWrite` as a **prop**; it deliberately does not call `campaignPermissions`
itself, because `requireStore` is `cache()`d on argument identity while each `campaignPermissions`
call allocates a fresh `{ marketing: ["write"] }`, so a second ask is a second
`organization.findUnique` plus a second `auth.api.hasPermission` on every render of the list. The
permission object is deliberately **not** hoisted to a module constant either:
`tests/unit/marketing/permission-gates.test.ts` matches the literal `storeAllows(handle, { … })` in
`_lib/access.ts` and would stop finding a gate there.

Still deliberately out, and the Marketing "Not here yet" card still says so: open and click tracking,
automations and welcome series, A/B tests, and saved templates — with duplicating a sent campaign named
as the way to write the same newsletter again. Known gap stated deliberately:
`tests/e2e/marketing-campaigns.spec.ts` covers everything above the service (the toast, a different
campaign id in the URL, the "Copy of <title>" heading, the copied subject, DRAFT status, an empty
delivery log, a drain that mails nobody again, and no Duplicate button for a member who cannot read
Marketing), but **nothing exercises a member who can read Marketing and not write it** — no built-in
role is in that state since this wave, so it would need a custom role created inside the spec.

**`login-reason-and-transit-warning`.** Phase 6's deferral is built: `CheckoutView.accountsEnabled` is
now `CheckoutView.accounts` and carries the store's `CustomerAccountsSetting` whole — `DISABLED`,
`OPTIONAL` or `REQUIRED`. No schema change and no query change; `loadCheckoutContext` already selected
`Store.customerAccounts`, and the view is never persisted, so the rename touches no stored data.

The storefront login now states its reason when a REQUIRED store bounced the shopper out of checkout.
`loginRequiredForCheckout(setting, next, base)` in `src/storefront/account/gate.ts` is true only for
REQUIRED with `next` exactly this storefront's `/checkout` (query and hash ignored), and
`accountContext` returns the setting it used to discard. It is pure and unit-tested with no request.

On a REQUIRED store the checkout's "Log out" **asks first**, because Phase 6's `unlinkCartOnLogout`
made that logout expensive: it clears `Cart.customerId`, cancels the open PaymentIntent and releases
the cart's reservations and gift-card holds, and the page then sends the buyer back to the login. The
cart's items are kept. On OPTIONAL and DISABLED nothing changed, and the server invariant is untouched:
`assertReadyToPay` still refuses a cart with no linked customer on a REQUIRED store, on both payment
paths.

Settings › Locations warns before deactivating a location with stock on its way.
`locationTransitSummary(storeId, locationId)` returns `{ incomingUnits, committedUnits, openTransfers }`
— `sum(InventoryLevel.incoming)` and `sum(InventoryLevel.committed)` at that location from one
aggregate, plus a count of `InventoryTransfer`s with that destination in IN_TRANSIT or
PARTIALLY_RECEIVED. `incoming` is written only by the transfer paths and is never a term of on-hand, so
it means exactly "stock is on its way here". `committedUnits` is read **only to choose the wording**:
`setLocationActive` refuses a deactivation outright while any unit is committed, and a destination that
is both receiving a transfer and holding an unfulfilled order is ordinary, so the banner must not
promise an outcome the server is about to deny. A new read; still no new write.

The two sentences live in `src/lib/commerce/transfers.ts` as `transitFact()` and `deactivateNote()`,
beside the rest of the transfer vocabulary, so `tests/unit/commerce/transfers.test.ts` can pin both
branches — again because this repo renders no components under Vitest, and the committed branch is the
one that would otherwise be silently wrong. Tones are deliberate: the **default** location gets a plain
subdued line with the fact alone (it has no Deactivate and no Make default, and most transfers land
there, so a permanent coloured box would be noise); a non-default active location gets a warning-tone
box, not the critical red this repo reserves for real errors; the confirm dialog keeps the critical
tone, because that is where the decision is.

**It is a warning and never a guard.** `setLocationActive` is unchanged and stays permissive, so a
destination can still be deactivated mid-flight and its transfers stay receivable and unwindable;
`tests/integration/transfers.test.ts` pins that deactivating succeeds while units are in transit, that
a later cancel still sends them home, and that `committedUnits` is exactly the number the server does
refuse on. Stated limit: the "Inactive" / "In transit" badges on the locations list were **cut** from
this item — the banner and the confirm dialog are on the screen where the merchant takes the decision,
and a badge on the list is decoration.

### Wave B — postponed, each with its scoped v1

Twenty items were confirmed real and then not built. Each is written here with the v1 its verifier
carved and why it waits, so the next wave can start from this file rather than from the original
note — several of which described a tree that has since moved.

**Fifteen of those twenty were then built, as wave B — see Appendix W.** Each of the fifteen is
struck below, with a pointer and a clause naming what its v1 cut, because a postponement that turned
out to be wrong is worth keeping beside the thing that proved it wrong; nothing here was deleted.
The five that still wait keep their entries whole and carry the reason, re-audited at the top of
wave B, at the end of each.

**`unemitted-webhook-topics`** (webhooks/API, M). ~~The v1 is the two fulfillment topics whose event
already happens and whose payload already exists: emit `FULFILLMENTS_UPDATE` from `updateTracking`
and `cancelFulfillment`, reusing `fulfillmentPayload`, and `FULFILLMENT_EVENTS_CREATE` from the one
`fulfillmentEvent.create` in `addFulfillmentEvent` with a ~10-line builder over the row. Both keep
the existing `emitOrderUpdated` beside them — Appendix M's rule is that a specific topic only stands
in for `orders/updated` when no money column moved, and neither of these is that case. Explicitly
out: `order_transactions/create`, because there is no chokepoint (14 `orderTransaction.create` sites
across three modules, so it needs a `recordTransaction()` helper first and a payload that strips
`paymentDetails`, `accountNumber` and `createdByUserId`), and the 21 other `notYet(...)` topics,
which have no write path instrumented at all. Postponed because a merchant would barely notice: both
fulfillment writes are already announced as `orders/updated`, so a receiver hears about every one of
them today, just with an order-shaped payload; and the settings screen refuses the rest honestly
rather than accepting a subscription and dropping deliveries.~~ — **built in wave B, see Appendix
W**: its v1 cut `order_transactions/create`, which has no chokepoint (14 `orderTransaction.create`
sites across three modules, so it needs a `recordTransaction()` helper and a payload that strips
three fields), and the twenty other `notYet(…)` topics, which still have no write path instrumented
at all.

**`webhook-subscription-fine-print`** (webhooks/API, S). ~~Almost all of it should stay out
permanently unless something subscribes: `includeFields`, `metafieldNamespaces` and `filter`
(reserved columns read nowhere), per-subscription `apiVersion` pinning (there is exactly one
version), custom headers, per-endpoint auth beyond the HMAC, batching, compression and ordering.
Replay stays out because it is **impossible as designed**, not merely unbuilt:
`runWebhookMaintenance()` deletes SUCCEEDED deliveries after 7 days and everything after 30, so
there is no past to replay from without a durable event log that does not exist. The three reserved
columns should not be dropped either — a migration for zero behaviour change, the same call Phase 6
made for the two reserved `JobType` values. The one part with bite, if a lead ever wants it: give
the subscriptions cache a short negative TTL (keep 30 s when the store has subscriptions, drop to ~5
s when the cached topic set is empty) so a brand-new endpoint on a second serverless instance starts
receiving in seconds, and say the window out loud in the Add-endpoint panel. It buys 25 seconds,
which is why it waits.~~ — **built in wave B, see Appendix W**: only the one part with bite was
built — the short empty-set TTL, now `WEBHOOK_CACHE_EMPTY_TTL_MS` at 5 s beside the 30 s
`WEBHOOK_CACHE_TTL_MS`, with the created-endpoint panel saying so. Everything else in this entry
stayed out and stays out unless something subscribes: `includeFields`, `metafieldNamespaces`,
`filter` (the three reserved columns are kept, not dropped), per-subscription `apiVersion`, custom
headers, per-endpoint auth beyond the HMAC, batching, compression, ordering, and replay, which is
impossible as designed rather than merely unbuilt.

**`api-surface-gaps`** (webhooks/API, S). ~~The breadth half is a wave, not a v1, and nothing calls
the API — fulfillment, refund, capture, cancellation, draft-order, discount, gift-card, metafield,
file, theme, webhook-subscription, return, transfer, review and order-editing endpoints, order
creation and cursor pagination all stay out. The one carveable v1 is the **collection read cap**:
give `GET /api/admin/{version}/collections/{id}` a document read whose `productIds` is complete
rather than the admin editor's first 250, then drop the 422 `PUT` raises for a manual collection
over 250, since the round-trip becomes faithful; the ceiling moves to the 5000
`collectionSchema.productIds` already allows, and past that a refusal worded for 5000. The
`products` array in the answer keeps its 250 cap — it is display data a client does not send back.
Postponed because the admin UI covers every one of these operations and nothing is silently lost
today: `PUT` already answers 422 naming the count rather than dropping products.~~ — **built in wave
B, see Appendix W**: only the collection read cap was built, and everything else in the cluster was
cut — the fulfillment, refund, capture, cancellation, draft-order, discount, gift-card, metafield,
file, theme, webhook-subscription, return, transfer, review and order-editing endpoints, order
creation and cursor pagination, plus raising the answer's own 250-row `products` display cap. The
ceiling moved to 5000 and a CUSTOM collection longer than that still cannot be replaced over the
API.

**`webhook-dns-rebind`** (webhooks/API, M). Do not build, and do not re-raise — this is a Phase 6
decision restated. If the trigger fires (the owner invites staff holding `settings:write`, or a
deployment is left on `PLATFORM_SIGNUP_MODE=open`), the v1 is to pin the delivery connection to the
address `assertDeliverableUrl` already validated and nothing else: replace the single `fetch` in
`webhooks/deliver.ts` with a `node:https`/`node:http` request carrying a `lookup` callback that
hands back only the checked address, keeping the timeout, the manual-redirect refusal, the 2 KB
response cap and every header. No dispatcher, no new dependency, no change to the URL guard or the
save-time check, and no multi-address retry — the queue retries anyway. One caveat handed back
rather than hidden: `.env.example` ships `PLATFORM_SIGNUP_MODE=open`, so invite-only is an
operational step `docs/DEPLOY.md` tells the owner to take, not a property of the tree, and this
deferral's premise becomes true at deploy time. **Still waiting after wave B, and restated rather
than reversed.** The residual TOCTOU is real, but registering an endpoint needs `settings:write` on
a store, signup is invite-only and there is no HTTP surface for it, so the only actors are the owner
and the staff the owner invited. The trigger above is unchanged and worth repeating: the moment the
owner invites staff holding `settings:write`, or a deployment is left on
`PLATFORM_SIGNUP_MODE=open`, build the carved v1. Against it, that v1 replaces the single `fetch` on
the live delivery path for zero behaviour change in this deployment — the kind of swap that earns a
trigger rather than a slot.

**`cart-merge-on-login`** (storefront/customers, M). ~~The skeptical finding changes the item: **the
stated harm does not happen.** The cart cookie is `cart_{storeId}`, per browser per store, and
nothing in the login path touches it — `completeCustomerLogin` calls `recordCustomerLogin` and
`refresh()` and no more — so a guest who fills a cart and signs in keeps that cart whole. What is
genuinely missing is a cart that follows a customer to a second browser, and `Cart.customerId` is
written only by `syncCheckoutCustomer` from the checkout page, so a merge would today only ever find
an old cart that reached checkout. The v1 if it is ever built: on a successful login, link the
cookie cart to the customer immediately, and fold the lines of the customer's most recent *other*
ACTIVE cart into it, marking that loser MERGED. Out: cross-device live sync, a cart that survives
the cookie being cleared, merging discount codes, gift cards, delivery selection or addresses (only
`CartLine` rows move), and any merge on logout. Postponed because the cost is one re-add on a second
device.~~ — **built in wave B, see Appendix W**: its v1 cut cross-device live sync, a cart that
survives the cookie being cleared, merging anything but `CartLine` rows (no discount codes, gift
cards, delivery selection, addresses or note), any merge on logout, and telling the shopper about a
line the merge dropped or clamped. It also gained a refusal the entry did not foresee: a cart whose
card payment has moved past cancelling is never a loser.

**`review-customer-cannot-edit`** (storefront/customers, M). ~~The v1 is a fourth account section,
`/account/reviews`, listing the signed-in customer's own reviews with two actions: a revision
rewrites rating/title/body and sends the row back to PENDING (clearing `publishedAt`, which the
`Review_published_pair` CHECK requires), so published text cannot be swapped without the merchant
seeing it; a withdrawal deletes the row, which also frees the customer to review that product again.
Out: editing `authorName` or `email` (they are the identity the moderation queue trusts), any edit
for a review left while signed out (there is no `customerId` to prove ownership, and an emailed
token is a whole auth surface), an edit history, and any staff notification — the queue's PENDING
badge is the signal. Postponed because nobody is stuck: staff deleting a review both removes the
text and re-opens the one-per-product slot. The real wart it would also fix is that a customer who
already reviewed a product is still shown the full form and only learns on submit.~~ — **built in
wave B, see Appendix W**: its v1 cut editing `authorName` or `email`, any edit for a review left
while signed out, an edit history and any staff notification — and the wart this entry names last is
cut too: the product page still shows the full form to a customer who has already reviewed that
product, because that section is a cached render that reads neither cookies nor headers. It fails
usefully now instead, pointing at the account page.

**`blog-comments`** (storefront/customers, L). ~~The cheapest honest move now is ~30 minutes and is
not the feature: **stop the admin offering a setting that means nothing.** The blogs manager lets a
merchant choose "Comments appear right away" and nothing ever appears — either drop the three-option
control to the truth or label it "Comments (not available yet)". If comments are ever built, the v1
is one `article-comments` section on the ARTICLE template with a name/email/body form, a `Comment`
row whose status derives from the blog's `commentPolicy` (CLOSED refuses, MODERATED → PENDING,
AUTO_PUBLISHED → PUBLISHED), published comments under the post, and an admin queue built from the
reviews index. Out of that v1: threading, author editing, a staff email on each comment (it needs a
new `NotificationKind` and therefore a migration), any spam service, comment counts, comment RSS and
per-article policy overrides. Postponed because a whole public surface with abuse handling is a wave
of its own, and comment spam is a cost the merchant pays for ever.~~ — **built in wave B, see
Appendix W**: only the honest half was built — the admin stopped offering the setting, and the
screen says comments are not available. The comment feature behind that copy is cut entire: no
`article-comments` section, no submit path, no moderation queue, and no staff email per comment,
which would need a new `NotificationKind` and therefore a migration. `Comment` and `CommentStatus`
stay in the schema with no reader and no writer, by design.

**`sitemap-pagination`** (storefront/customers, M). A personal-use store does not need this and
should not pay for it: the protocol limit is 50,000 URLs or 50 MB and this store type will not
approach a tenth of that. The v1 if ever: `generateSitemaps()` in `src/app/sitemap.ts` returning ids
from a count, with `getSitemapEntries(storeId, { skip, take })` paging in ~40k chunks, which is the
only supported way to split a Next metadata sitemap. Out even then: path-mode sitemaps (unserved on
purpose), image/video/news extensions, and a hand-written index route. The one cheap thing, **if and
only if that file is opened for another reason**: a `take: 45_000` on each of the five `findMany`
calls plus a `console.warn` when one comes back full, so the day it matters is a log line rather
than silence. Building it now would also cost the sitemap's one real asset — the `"use cache"` read
with four tags would have to be re-tagged per page or lose its single-invalidation property. **Still
waiting after wave B**, for a design cost rather than for scale: paging would cost
`getSitemapEntries`' one cached read with its four tags, which any content edit expires in a single
invalidation, and would need `orderBy: { id: "asc" }` added to five queries that do not order at all
today, without which page boundaries shift between requests. The cheap guard-rail above is still
worth folding in the next time that file is opened for another reason — no wave B item opened it.

**`campaign-market-pricing-in-email`** (marketing/markets/analytics, M). ~~The v1 is to price the
featured block per recipient: resolve each recipient's country from their default `MailingAddress`,
map it through `pickMarket`, and apply `marketPrice` and display currency inside the per-recipient
render — the send loop already builds one email per recipient, so the shape is there. Out:
per-market bodies or subjects, a market picker in the editor, per-market availability, and any
special handling for a recipient with no address (they keep the base price, covered by the editor's
existing warning). Postponed because it cannot fire here — one ACTIVE market, 0 bps, no currency,
and no campaigns — and the editor already prints "Prices here are your base prices…" whenever a
repricing market exists. Building it also needs a decision this wave could not make: whether a
campaign's price is a promise, and what happens when the recipient's IP country disagrees with their
saved address.~~ — **built in wave B, see Appendix W**: its v1 cut the market's
`displayCurrency`/`displayRate` presentment — only `priceAdjustmentBps` is applied, so an adjusted
email still prints the store's currency — as well as per-market bodies or subjects, a market picker,
per-market availability and any use of the recipient's IP country. This entry's closing sentence is
also stale: the editor no longer prints "Prices here are your base prices…", it says which price
each subscriber is quoted and warns that the page they land on is priced for wherever they are
browsing from.

**`review-staff-email-digest`** (marketing/markets/analytics, S). ~~The honest v1 is a **throttle,
not a digest**: cap `STAFF_NEW_REVIEW` to one email per store per hour and have that email say how
many reviews are waiting, using the existing `consume()` window rather than a new job type or
notification kind. A real digest — hold reviews, batch on a schedule, render a multi-review template
— is a second thing and stays out. Postponed because the ceiling is real but remote
(`REVIEWS_PER_STORE_PER_MINUTE` is 60, and this store has zero reviews) and the Settings toggle
stops the burst in one click.~~ — **built in wave B, see Appendix W**: the throttle was built and
the digest behind it was cut: nothing is held back and re-sent, there is no batching schedule and no
multi-review template. What the held reviews have instead is the moderation queue and the count in
the next email.

**`markets-vs-shipping-zone-drift`** (marketing/markets/analytics, S). ~~The v1 is one read and one
line of copy on Settings › Markets: compute the countries the store ships to with the checkout's own
rule and print an inline warning on any market card naming a country outside it. Nothing more — no
auto-creating a zone, no blocking the save, no province-level check, and no warning in the other
direction, since a shipping zone with no market is normal. Postponed because it would be permanently
silent here: `shippingCountries` returns every country as soon as any zone is rest-of-world, and
this store has one. Worth doing when Markets is next opened for another reason.~~ — **built in wave
B, see Appendix W**: its v1 cut auto-creating a zone, blocking the save, a province-level check and
any warning in the other direction — and, as this entry predicted, the warning is permanently silent
on a store with a rest-of-world zone, so it is proved against a throwaway store rather than by a
browser spec.

**`metafield-value-editors`** (catalog/theme/settings, M). ~~The v1 ends the dead end on the three
owner types that already have a page and a stable id — add `<MetafieldsCard>` to Settings › General
(SHOP), the location page and the draft order page — and flips PRODUCTVARIANT to `available: false`,
which makes Settings › Custom data show it with the "Coming later" badge the page already renders.
Out: a per-variant editor (variants are rows in a dialog whose draft rows may have no id yet, so its
card would need save semantics that fight the form's save bar), PAGE/ARTICLE/BLOG/MARKET/DISCOUNT,
and any storefront or API read of metafield values. Postponed because the payoff is thin: metafield
*values* are read by nothing outside that admin card — no storefront, neither HTTP API — so what the
v1 gives a merchant back is a note only the admin shows. **If a later wave wants the ten-minute
version, the `available: false` flip alone is honest and costs four lines.**~~ — **built in wave B,
see Appendix W**: its v1 cut the per-variant editor (PRODUCTVARIANT is now `available: false` and
shows the "Coming later" badge), PAGE/ARTICLE/BLOG/MARKET/DISCOUNT, and any storefront or HTTP-API
read of metafield values — so this entry's own "the payoff is thin" verdict still holds: the values
are read by nothing outside the admin card.

**`theme-templates-not-editable`** (catalog/theme/settings, L). ~~The v1 is CUSTOMERS_ACCOUNT and
CUSTOMERS_LOGIN only: add those two kinds to `TEMPLATE_KINDS`, give each a default template holding
one new section type rendering exactly today's React, and wrap the pages in `<RenderTemplate>` so a
merchant can add sections above and below. Out: GIFT_CARD and METAOBJECT — **there is no storefront
route for either**, so those are new features rather than missing templates — CUSTOMERS_ORDER and
CUSTOMERS_ADDRESSES until the pattern is proven, and any settings on the account section itself.
Postponed because nothing is broken: the account pages already render inside the shop layout with
the theme's header, footer and CSS variables, so what is missing is section composability on four
low-traffic pages, for an operator who is also the developer.~~ — **built in wave B, see Appendix
W**: its v1 was cut in half again, to CUSTOMERS_ACCOUNT alone: CUSTOMERS_LOGIN and four other kinds
— GIFT_CARD, METAOBJECT, CUSTOMERS_ORDER and CUSTOMERS_ADDRESSES — stay out, and so do settings on
the account section itself. CUSTOMERS_LOGIN was cut for a concrete reason rather than for size: wave
A put a conditional "why we are asking" banner on that page, and moving it into a section would
either lose the banner or make a theme section read a checkout setting.

**`menu-metaobject-link`** (catalog/theme/settings, S). **Nothing to build until a metaobject entry
has a storefront URL.** The gap is real — `MENU_ITEM_TYPES` lists 12 of the schema's 13 values — but
the original justification ("a plain URL item reaches the same page today") is wrong in the
merchant's favour, because there is no page: nothing under the storefront knows the word metaobject,
and such an item would fall through `urlFor`'s default to `/`. When a destination exists, the v1 is:
add METAOBJECT to `MENU_ITEM_TYPES`, add a `case` to `urlFor` resolving entry id to
`/{definition-handle}/{entry-handle}`, load the entries in `resolveMenu`'s existing `Promise.all`,
and add it to the editor's pickable list. Shipping the enum value alone would ship a nav item that
silently links to the home page. **Still waiting after wave B**, blocked on a prerequisite that is
its own feature rather than a smaller version of this one: nothing under the storefront knows the
word metaobject, there is no `(shop)/{definition}/{handle}` route, and `MetaobjectEntry` has no
handle or per-store unique index — which would be a migration wave B's groundwork deliberately did
not carry. When a destination exists, the v1 above is four small edits plus a drift guard asserting
`MENU_ITEM_TYPES` equals the Prisma enum exactly.

**`review-publish-cache-tag`** (catalog/theme/settings, S). ~~The over-invalidation is real and
broader than the original note: **both** cached storefront review reads carry
`tags.reviews(storeId)`, so publishing one review expires the cached review summary of every product
in the store. The v1 is to drop that tag from the two reads and from `invalidateReviews`, leaving
the per-product tag alone, and either delete `tags.reviews` or keep the key with a comment saying it
is reserved. Postponed for two reasons: nobody perceives the cost at a few reviews a week (both
readers are per-product and their pages were going to re-render on their own `cacheLife("hours")`
anyway), and `src/server/cache.ts` writes the intent down — removing the tag reverses a documented
reservation for a read that may yet be built, in the same spirit as the reserved `JobType` values.~~
— **built in wave B, see Appendix W**: of this entry's two endings the wave took the second:
`tags.reviews` was **not** deleted. The key is kept in `src/server/cache.ts`, reserved and passed to
no `cacheTag`, in the same spirit as the reserved `JobType` values — and a source scan holds the
reservation, so putting it back on a read means putting the write that expires it back too.

**`draft-order-inventory-hold`** (orders/money, M). ~~`DraftOrder.reserveInventoryUntil` is
genuinely dead — declared and read nowhere. The v1 is a "Reserve stock until <date>" control that
writes it, holds `available → reserved` per routed line through a draft-scoped twin of
`reserveForCart`, and consumes those rows when the draft completes; out even then are re-reserving
on every edit, reserving custom non-variant lines, and any buyer-facing "held for you" copy.
Postponed because the merchant already has a better path: completing the draft turns it into a real
order through `placeOrder`, which commits the stock and, with `holdUnpaidFulfillment`, opens it with
an `AWAITING_PAYMENT` hold that `markAsPaid` clears. Nothing in the admin offers or implies the
reservation, so nobody is misled; and building it means a second claim path through the hottest
stock-locking code in the app, since `consumeCartReservations` and `claimOpenForCart` are keyed on
`cartId`.~~ — **built in wave B, see Appendix W**: its v1 cut re-reserving on every edit (completion
reconciles the difference instead), reserving custom non-variant lines, any buyer-facing "held for
you" copy, and silently re-taking a lapsed hold — its date stays as history until the merchant
clears it.

**`order-edit-shipping-lines`** (orders/money, L). ~~The v1 for a later wave: add or remove **one
whole** shipping line on a placed order at a price the merchant types, with its own `TaxLine` rows
at the order's stored rates, priced through the same two-halves money model as items. Out of that
v1: re-rating against Appendix G, changing `deliveryMethodType` or `pickupLocationId`, editing an
existing line's price in place, and touching SHIPPING-class discount allocations — a free-shipping
discount on the order would have to refuse the edit rather than be re-evaluated. The workaround is
only half real: refunding shipping is built, but there is no way to *add* a shipping charge, so a
merchant who under-charged postage raises a second draft-order invoice. Clunky rather than broken,
and the cost is the reason to wait — `currentDiscountedPrice` is read by `suggestRefund`,
`RefundShippingLine` rows accumulate against it and analytics sum `ShippingLine.discountedPrice`, so
a badly-shaped added line corrupts refunds and reporting at once.~~ — **built in wave B, see
Appendix W**: only the adding half was built. The removal half is cut: over-charged postage still
comes back through the refund screen's shipping rows, which has always worked. Also cut, as this
entry asked: re-rating against Appendix G, changing `deliveryMethodType` or `pickupLocationId`, and
editing an existing line's price in place. An order carrying a SHIPPING-class discount refuses the
edit rather than having the discount re-evaluated, exactly as written here.

**`order-edit-no-auto-charge`** (orders/money, L). Nothing to build. The feature is "charge the
buyer's saved card for the difference an edit created", which needs a vaulted payment method: a
SetupIntent at checkout, a stored `payment_method` per customer, and an off-session PaymentIntent
raised by the edit. That is Stripe scope, and the same keys gate the roadmap already used to defer
subscriptions — a fake-Stripe test of an off-session charge would assert our own assumptions back to
us. The one sub-piece buildable against the fake, capturing a partial amount of an open
authorisation from the UI, is separate work and is already covered by the `amount` parameter
`capturePayment` takes. Meanwhile the manual path works and the order page offers it:
`canMarkAsPaid` includes `addedByEdit` for exactly this case. **Still waiting after wave B**,
blocked environmentally rather than by a judgement about value: a vaulted payment method needs a
SetupIntent at checkout, a `stripeCustomerId` and a stored payment method per customer, and the keys
here are empty, so a fake-Stripe test of an off-session charge would assert our own assumptions back
to us. The manual path still works and wave A gave Mark as paid an amount; wave B's added postage
rides the same `addedByEdit` route to it.

**`fulfillment-scheduling-and-routing`** (orders/money, M). ~~Both halves are confirmed missing:
`FulfillmentOrder.fulfillAt` is read in four places and written nowhere, so SCHEDULED is unreachable
and two banners are dead code, and `assignedLocationId` is written only at creation. The half worth
building later is **re-routing alone**: move a fulfillment order that has shipped nothing and holds
nothing to another active location, moving its committed units with it under `lockStockRows`.
Scheduling stays out — writing `fulfillAt` needs a `SCHEDULE_DUE` producer, which is a fifth
claimant on the cron route for a feature no screen asks for. Postponed because neither half hurts
anybody at this scale: a one-location store cannot mis-route, `routeLines` is deterministic on
stock, and the merchant's escape (fulfil from the assigned location, correct with an inventory
adjustment) is the one they would need anyway. Phase 6 deferred it over contention in
`operations.ts`; that reason has lapsed, and this one replaced it.~~ — **built in wave B, see
Appendix W**: only the re-routing half was built; scheduling is cut. `FulfillmentOrder.fulfillAt`
still has no producer, SCHEDULED is still unreachable, and the two banners this entry calls dead
code stay dead — now deliberately so, because a `SCHEDULE_DUE` producer is a new claimant on the
cron route for a feature no screen asks for.

**`appendix-a-unverified`** (ops/tests, M). Not a wave item at all. Appendix I's "Not verified
against shopify.dev" sentence still stands, but nothing downstream depends on Shopify's spellings:
Appendix N's deviations open with "REST, not GraphQL" and offset paging, so this app's HTTP API is
explicitly not Shopify-shaped, and the enum and union names are internal vocabulary no external
client reads. The two behavioural points with teeth are already pinned against our own rule, and the
abandoned-checkout delay is not a constant to verify at all — it is
`Store.abandonedCheckoutDelayMinutes`, chosen per store. The decisive point: it is a research pass
against a live external site with no code change on either outcome, so no test can prove it done,
which is the bar every other item here is held to. If it is ever wanted, fold each point into the
next area that already touches that file and strike it from the list then. **Still waiting after
wave B**, blocked on the open web with no code change on either outcome. No test in this repo can
prove it done, which is the bar every built item is held to; if it is ever wanted, fold each point
into the next area that already touches that file.

**Two items were refuted** — not postponed, not gaps.

**`markets-in-analytics`** is mis-stated in a way that changes the work. `StorefrontEvent` has no
`marketId`, which is true, but it carries `countryCode` and `MarketRegion` is uniquely keyed on
`(storeId, countryCode)`, so a country-to-market breakdown is a **join, not a column**; and
`Order.marketId` has existed since Phase 5, so "no report can break sales down by market" needs no new
data at all. Two things argue against building either half now: there is nothing to compare (this store
has one market), and the session half would be mostly empty and slightly wrong where it is not — the
beacon fills `countryCode` from `x-vercel-ip-country` only, so every one of the 7,130 local rows has a
null country and off Vercel it is always null, and the beacon never reads the `sc_country_{storeId}`
cookie that `pickCountry` prefers, so a buyer who checked out to another country would be bucketed
under the market they were *not* shown.

**`dead-enum-cleanup`** is settled by design in three places, not pending — Appendix I and Appendix U
both record `JobType.METAFIELD_CLEANUP` and `BEST_SELLING_RECOMPUTE` as reserved values with no
producer and no handler, deliberately. There is also a reason not to drop them that the original
deferral did not have: **both are load-bearing test fixtures precisely because nothing else produces or
handles them.** `tests/integration/jobs.test.ts` registers an ad-hoc handler for METAFIELD_CLEANUP to
test the drain's time budget without colliding with real queue work, and creates
BEST_SELLING_RECOMPUTE rows to test stale-job recovery; `tests/e2e/settings-jobs.spec.ts` inserts a
FAILED METAFIELD_CLEANUP row for the Jobs screen. Dropping either breaks all three, and a dropped
Postgres enum value is awkward to reverse.

### Known gaps, said out loud

Deferred with a reason, and none of them blocking:

- **`reconcile-counters`** — the one standing item this wave dropped, and its own critic nominated it
  ("build it if the wave has room, drop it first if it does not"). Verified: **no drift path exists
  today** — there is no order delete path in `src/`, nothing reassigns `Order.customerId` after
  placement, and every increment shares its source's transaction — so the pass would correct nothing on
  any database that exists. Against that it is the most review-expensive thing on the list: five raw
  `UPDATE … FROM (SELECT … GROUP BY …)` statements whose correctness rests on subtle semantics
  (`amountSpent` is `SUM(netPayment + totalOutstanding)`, not `totalPrice`, because `place.ts` seeds it
  with `totalPrice` while `recomputeOrder`'s delta is 0 at placement), and the failure mode of getting
  one wrong is that the pass **silently overwrites correct data with a wrong recomputation** — strictly
  worse than having no pass. It would also have been the wave's only new maintenance pass and its only
  new public key in the cron response. Build it beside `retention.ts` once a counter has actually
  drifted, or once a new increment site lands.
- **The presigned-PUT half of `signed-direct-to-bucket-uploads`** — `@aws-sdk/s3-request-presigner` is
  not installed, and the path is unexercised until real uploads start. The half that needed no platform
  answer shipped in group 1. The honest first step for the rest is still checking the platform's own
  request-body ceiling, which could not be verified from here — so `docs/PLAN.md`'s "Vercel accepts
  100 MB bodies" is now **flagged as unverified rather than replaced**, because swapping in a second
  unchecked number would leave the same problem with a fresher date on it.
- **"Send on a date" for gift cards** — `GiftCard.sendNotificationAt` stays unwritten and no cron
  claimant reads it. Writing the column without a claimant would put a promise on the product page that
  nothing keeps, and adding a claimant is a second maintenance pass in a wave that already deferred the
  one it had. Recorded as a stated limit, not a half-built feature.
- **The "Inactive" / "In transit" badges on the locations list** — cut from the transit-warning item to
  keep its builder small. The banner and the confirm dialog are where the decision is taken; a badge on
  the list is decoration, and it was the only part of the item that would have put a third file in that
  builder's hands for no new information.
- **The five Wave B items above that still wait** — `webhook-dns-rebind`, `order-edit-no-auto-charge`,
  `sitemap-pagination`, `menu-metaobject-link` and `appendix-a-unverified` — each with the v1 its
  verifier carved and the reason it waits, re-audited at the top of wave B. The other fifteen of that
  list were built in wave B and are struck there; Appendix W records what each one shipped and what
  its v1 cut.

True but unfinished, said plainly:

- **The `.data/mail` directory still grows**, just more slowly. Nine specs sweep now; two residues are
  named above with counts — the seeded demo owner's 900 files, which nothing sweeps on purpose, and
  three specs that build the path in two pieces and so are invisible to the scan. The follow-up is one
  `afterAll` each plus widening the scan's pattern.
- **The gift card recipient is stored and frozen but rendered nowhere.** `getCart`'s line map does not
  return `attributes`, so two gift lines look identical in the drawer, the cart page, checkout and the
  Storefront API, and a buyer who removes one cannot tell which recipient they deleted.
- **Nothing exercises a member who can read Marketing but not write it.** No built-in role is in that
  state since this wave, so the case needs a custom role created inside the spec.
- **`tests/e2e/settings-policies.spec.ts` now mutates a seeded row.** It is the only spec in the suite
  that does. A run killed between its `beforeAll` and its `afterAll` loses a hand-written contact
  policy on the demo store; the file's header says so.
- **The restock "remainder" branch has no live caller.** When a line's fulfillment rows cannot account
  for the units being restocked, the remainder goes to the oldest parcel's location — but `fromFulfilled`
  is capped and the parcel sums are maintained in one transaction at both ends, so nothing reaches it
  today. It is belt and braces and the code says so, rather than implying a case that happens.
- **The groundwork migration is a fixed point for every row, and byte-preserving for none it matches.**
  A matched role's permission column comes back as canonical `jsonb` text rather than the bytes its
  writer sent. Harmless today, recorded so nobody builds on the assumption that the column round-trips.

## Appendix W — Phase 7 as built: the backlog, wave B

Appendix V postponed twenty items, each carrying the v1 its verifier carved. Wave B re-planned those
twenty and built **fifteen of them, through twelve work items**, leaving five that still wait: one
groundwork commit (`7097e1d`), three group commits (`b3f4886`, `2323c15`, `d2908a1`) and this
document. Fifteen and twelve are different numbers because three work items each close two Appendix V
entries — `webhook-fulfillment-topics` closes `unemitted-webhook-topics` and
`webhook-subscription-fine-print`, `admin-stops-over-promising` closes `blog-comments` and
`markets-vs-shipping-zone-drift`, and `customer-reviews-and-one-tag-fewer` closes
`review-customer-cannot-edit` and `review-publish-cache-tag`. Every one of the twenty is still in
Appendix V: the fifteen struck there with a pointer here and a clause naming what its v1 cut, the
five restated with the reason each waits. Nothing was deleted, because a postponement that turned out
to be wrong is worth keeping beside the thing that proved it wrong.

**No environment variable came out of this wave, and no column.** The plan predicted that; what makes
it true is the commits, and they were read rather than trusted: `git show --stat` over all four
touches `.env.example`, `README.md` and `docs/DEPLOY.md` not at all, and `prisma/` exactly once — one
line in `schema.prisma` and one migration holding one statement. So those three files are unchanged
by this wave, and this appendix says so instead of them. `tests/unit/docs.test.ts`'s env scan (which
sees a literal `process.env.NAME` under `src/` and nothing else) therefore needed nothing, and
neither did anything else a deployment has to know about: no new enum value, no `JobType`, no
`NotificationKind`, no `WebhookTopic`, no maintenance pass and no cron response key. The two webhook
topics wave B started emitting were already `WebhookTopic` values; moving a topic from reserved to
emitted is a code change and not a schema one.

### Groundwork — one index, one rule, one guard

**One migration, and it is an index.** `prisma/migrations/20260920090000_phase7b_groundwork/migration.sql`
holds a single `CREATE INDEX "InventoryReservation_draftOrderId_idx" ON "InventoryReservation"("draftOrderId");`,
beside `@@index([draftOrderId])` in the schema. Postgres does not index a foreign key on its own and
Prisma does not add one, and `draft-order-inventory-hold` claims and releases reservations by that
column. After it landed, `prisma/` was closed for the wave and no work item opened it. **Correction to
the plan's own wording, carried here so a later reader does not repeat it:** `InventoryReservation`
did *not* index "only `cartId`". It already carried three indexes — `[storeId, expiresAt]`,
`[cartId]` and `[inventoryItemId, locationId]` — and the gap was simply that none of them covered
`draftOrderId`. The migration is unchanged; the sentence explaining why it was needed is.

**Where this store ships at all is now stated once**, in `src/lib/commerce/shipping.ts`:
`shipsEverywhere(rows)` and `shippingCountryCodes(rows)`, pure over a flat list of zone country rows
typed `ShippingCountryRule` — a `Pick<>` of the module's own `DeliveryZoneCountryInput`, so there is
no second vocabulary. Checkout's `shippingCountries()` is the first caller and the admin's markets
warning is the second; copying three lines of a money-adjacent rule into a settings screen is how two
answers drift. **Second correction to the plan's wording:** the plan told the builder to *create*
`src/lib/commerce/shipping.ts` and `tests/unit/commerce/shipping.test.ts`. Both already existed — the
first is the ~570-line Appendix G rate resolver (`resolveDeliveryOptions`, `matchZone`,
`destinationIsRestOfWorld`), the second is its pin — so groundwork added two exports to one and five
cases to the other. **That is one of the six things a reader would otherwise rediscover:** that file
now carries two small pure helpers alongside the Appendix G resolver, which is a second
responsibility in one file, and it was chosen over a new file on purpose, because the helpers are the
same subject read a different way and a `shipping-countries.ts` beside `shipping.ts` is how a reader
learns to look in two places.

The consolidation is **not** byte-for-byte equivalent to the three lines it replaced, and the one
input where it differs is worth the sentence. A `DeliveryZoneCountry` row may carry both a
`countryCode` and `restOfWorld: true` — the two are independent columns with no constraint between
them, kept consistent only by the two write sites in `src/server/modules/shipping/index.ts`. The old
code put such a code into the union; `shippingCountryCodes` drops it, because it tests the marker flag
rather than trusting that a marker's code happens to be null. Checkout cannot see the difference —
such a row answers `shipsEverywhere` first, and the full `COUNTRIES` list comes back before a union
is built — but the second caller was specified to ask for codes *without* asking `shipsEverywhere`
first, so the contract had to be true by construction rather than by writer discipline. Three further
contract points, all stated in the module: an empty row list means everywhere rather than nowhere (a
store that has drawn no map ships anywhere); the codes come back exactly as stored, unnormalized on
purpose, so the helper never disagrees with what `matchZone` does with the same rows; and
`shippingCountries` keeps its own `COUNTRIES` filter and its empty-union fallback unchanged — an
address form with no countries on it cannot be completed at all, which is what makes that fallback
load-bearing rather than defensive.

**`tests/unit/theme-kinds.test.ts` pins the five places a template kind has to be wired**:
`TEMPLATE_KINDS` (`src/lib/schemas/theme.ts`), the `TemplateKind` union
(`src/storefront/theme/types.ts`), `TEMPLATE_LABELS` (the theme editor's `types.ts`),
`DEFAULT_TEMPLATES` (`src/storefront/theme/defaults.ts`) and `previewPageData`'s switch
(`src/server/storefront/preview.ts`). Three design facts, each a correction to the brief it was built
from:

1. **`previewPageData` keeps a `default` arm**, so the guard reads the *source* for an explicit
   `case "<KIND>"` rather than calling the function. The switch ends
   `default: return { page: {}, missing: null };`, so any runtime assertion that it "answers for every
   kind without throwing" is true for every string — including a kind wired nowhere — and could never
   fail. A kind is excused only by the test's own `NO_PREVIEW_DATA` allowlist, which today holds
   exactly INDEX, LIST_COLLECTIONS, CART, PASSWORD and NOT_FOUND.
2. **The `TemplateKind` union itself is pinned by `tsc --noEmit`**, through
   `TEMPLATE_LABELS: Record<TemplateKind, string>`, and not by the test file. A `satisfies` written in
   a `.test.ts` proves nothing, because vitest transpiles without type checking. So the test compares
   `TEMPLATE_KINDS`, `Object.keys(TEMPLATE_LABELS)` and `Object.keys(DEFAULT_TEMPLATES)` as runtime
   sets — `DEFAULT_TEMPLATES` is typed `Partial<Record<…>>`, which is exactly why a missing entry
   there is invisible to `tsc` and visible only here — and says in a comment where the union's own
   guard lives.
3. **A guard with two ways around it guards nothing**, so the fixer pass closed both. `NO_PREVIEW_DATA`
   is pinned to its five literal entries, because widening it was the one way to make the preview
   check green while shipping the half-feature the guard exists to catch; widening it is now an
   explicit, reviewable edit. And the `case "KIND":` scan is scoped to the text between
   `switch (kind) {` and its `default:` arm, with block and line comments stripped and the arm
   required to begin a line — so an arm written in a comment, in a removed draft, in a message string,
   in another switch in the same file, or after `default:` no longer counts as wiring. A synthetic
   source with six decoys and one real arm pins that scoping: a source-scanning guard needs a test of
   the scanner, not only of the thing scanned.

Both sides of the test derive from the lists, so the eleventh kind becoming the twelfth needed no
edit here — and group 2's theme builder did not make one.

### Group 1 — an admin that promises less, and a long collection that survives

**`admin-stops-over-promising`** (closes `blog-comments` and `markets-vs-shipping-zone-drift`). Two
screens stopped offering a merchant something the store cannot deliver.

*Blogs.* The comment setting is now one value. `BLOG_COMMENT_POLICIES` in
`src/lib/schemas/content.ts` is the exported option list the admin renders — `CLOSED`, "Comments are
off" — while `blogInputSchema` and `Blog.commentPolicy` keep all three values on purpose: a row
already holding MODERATED or AUTO_PUBLISHED saves unchanged, so nothing is lost and the list grows
its entries back the day comments are built. The screen states the truth in two places, under the
blogs table and as help on the dialog's Comments field ("Comments aren't available yet: a post never
shows a comment form, so nothing is collected, moderated or published"), and the Comments column
reads "Comments are off" for any stored value, because that is what actually happens. The page
subtitle was fixed rather than left contradicting the table below it — it read "Every post belongs to
a blog. Each blog gets its own address and comment setting." and now stops at the address —
and `tests/e2e/online-store-content.spec.ts` asserts the page shows no "comment setting" text, so the
two halves of that screen cannot disagree again. Any document quoting "Comments are approved first"
is stale. The comment feature itself stays unbuilt, and this is the record of why: a public submit
surface with abuse handling, a moderation queue and permanent spam cost is a wave of its own, and a
staff email per comment would need a new `NotificationKind` — a migration this wave does not carry.
`Comment` and `CommentStatus` stay in the schema with no reader and no writer, by design.

*Markets.* Settings › Markets warns, per market card, when a market names a country no delivery zone
covers: "<Country> is in this market, but no shipping zone covers it, so a buyer there can't check
out. Add it to a zone in Settings › Shipping and delivery." It asks checkout's own rule through
groundwork's helpers, via `shippingCountryCodesForStore(storeId)` in `src/server/modules/markets/index.ts`
— one read of `DeliveryZoneCountry` answering `Set<string>` or **null meaning everywhere** — so the
warning and checkout's "We don't ship to this country yet" refusal cannot drift apart. **Checkout has
three branches and the admin matches all three**, which the first cut did not:
`shippingCountryCodesForStore` answers null for no zone rows, for any rest-of-world row, *and* for a
code union that filters the real country list down to nothing — the case checkout covers with
`return list.length ? list : COUNTRIES`. Two states the schema permits reach that third branch (a row
carrying neither a code nor the marker, and a zone naming codes no country list knows), and without
it the admin flagged every country of every non-primary market as un-shippable while checkout shipped
there happily: the exact drift the item exists to prevent. The screen's two pure rules live beside it
in `settings/markets/shipping-gap.ts` — `unshippedCountries(countries, shipsTo)` (null warns about
nothing) and `namesSentence(countries)` ("Norway", "Iceland and Norway", "Iceland, Norway, Denmark and
1 more") — pinned by `tests/unit/markets-shipping-gap.test.ts`, so deleting the prop or the warning
element no longer leaves the item's tests green. Codes are compared exactly as stored, never
case-folded, matching the helper's contract. It is a warning and never a guard: the save path still
accepts a market created before its shipping zone, which is a legitimate order of work. Deliberately
out: auto-creating a zone, a province-level check, blocking the save, and any warning in the other
direction — a shipping zone with no market is normal, and the primary market catches it. **The
warning is silent on any store with a rest-of-world zone**, which includes the seeded demo store, so
`tests/e2e/settings-markets.spec.ts` cannot see it; it is proved instead against a throwaway store in
`tests/integration/markets.test.ts`.

**`collection-document-read-cap`** (closes the one carveable piece of `api-surface-gaps`). A manual
collection now round-trips through the HTTP API instead of being refused.
`GET /api/admin/2026-09/collections/{id}` reads through `getCollectionDocument`, so a CUSTOM
collection's `document.productIds` holds every product it contains — all membership rows, ordered
`position` then `createdAt` — with no cap below the collection's own size, and `productsCount` is the
real count. The answer's `products` array (the picker's id/title/status/imageUrl rows) still stops at
250 on purpose: it is display data a client does not send back, and loading 5000 products with their
featured media into one response is a different problem. On a long manual collection those two fields
are therefore deliberately different lengths.

**An automated (SMART) collection's `productIds` is *not* complete** — it keeps the editor's 250. The
first cut did not branch on type, which broke a round trip that worked before: `saveCollection`
ignores `productIds` for SMART (it writes rules), so the complete array was ids nothing reads, and a
SMART collection of more than 5000 could no longer be `PUT` at all, because its own document failed
`collectionInputSchema`'s `.max(5000)` on the way back in. `getCollectionDocument` now returns the
editor's read unchanged for any non-CUSTOM collection.

`COLLECTION_DOCUMENT_PRODUCT_LIMIT` (`src/server/api/documents.ts`) moved from 250 to 5000 and its
*meaning* moved with it: it used to mirror `getCollectionForEdit`'s `take`, it now mirrors
`collectionInputSchema.productIds`' own `.max(5000)`. The two numbers are pinned to each other by two
assertions in `tests/integration/api-tokens.test.ts` — a document of exactly the limit parses, one
more does not — so whoever raises the schema's max raises the constant in the same commit or that
test goes red. **The over-limit 422 is answered before the body is parsed**, from a cheap pre-read
(`getCollectionSize`, `{ type, productsCount }`), because a client doing the advertised round trip
sends back a document longer than the schema will parse and would otherwise meet zod's "Too big:
expected array to have <=5000 items" instead of the sentence written for it. Three reads, three jobs,
and they are commented to say so: `getCollectionForEdit` (`take: 250`) is the admin editor screen's,
`getCollectionDocument` is the API's, `getCollectionSize` is the API write's pre-read. They should not
be merged later.

**The membership write is no longer one upsert per product.** `saveCollection`'s CUSTOM branch reads
the current rows, leaves alone every row already sitting where the document puts it, deletes the rest
in one `deleteMany` and writes the additions in one `createMany` — a fixed handful of statements
instead of N sequential round trips inside one interactive transaction. That is what makes "a manual
collection of any length round-trips" true at the new ceiling rather than only at 260: the old loop
would have been 5000 round trips against a hosted database, past any serverless request budget (the
collections route declares no `maxDuration`, and `docs/DEPLOY.md` records Vercel Hobby's 60 s
ceiling). What a moved row loses is its `createdAt`, which is only ever read as the tiebreaker behind
the explicit `position`.

**One bug the review turned up, fixed by the lead in the same commit.** The admin collection editor
loaded `getCollectionForEdit`'s first 250 products and saved what it had loaded, and
`saveCollection`'s CUSTOM branch deletes every product the saved list leaves out — so opening a
260-product collection in the admin and pressing Save dropped ten rows with nothing on the screen
saying so. `saveCollection` now takes `opts.seenWindow`: the caller says it was shown only the first
N products, in the editor's own order, and every membership row past that window is kept, in order,
after the edited ones, minus any the edit itself already names. The editor's action passes
`{ seenWindow: COLLECTION_EDITOR_WINDOW }`, and that constant (250) is also `getCollectionForEdit`'s
`take`, so the read and the write cannot drift. **The API passes no window, so a document is still
the whole truth** — that is its contract. The form now says "Showing the first 250 of 260 products.
The other 10 stay in this collection, after these, when you save." Because the editor is safe again,
the API's over-5000 refusal points back at it. Remaining limit, said out loud: the editor still
cannot *show* or reorder products past its first 250 — it keeps them, it does not page them — and
the window is computed at save time, so a membership change by somebody else between load and save
shifts which rows count as unseen.

**How a client pages past the display cap: it does not, because there is nothing to page.** The
endpoint takes no `page`/`pageSize` and did not gain one. A client that wants the products beyond the
first 250 display rows takes their ids from `document.productIds` and reads each through
`GET /api/admin/2026-09/products/{id}`; the products list endpoint has no `ids` filter and no
collection filter, so there is no bulk shortcut. The only real ceiling left is 5000: a CUSTOM
collection longer than that cannot be replaced over the API at all.

**`review-staff-throttle`** (closes `review-staff-email-digest`). STAFF_NEW_REVIEW is **throttled, not
digested**: at most `STAFF_REVIEW_EMAILS_PER_WINDOW` (1) email per store per `STAFF_REVIEW_WINDOW_MS`
(one hour), against the existing `ApiRateWindow` limiter under `review-digest:<storeId>`
(`reviewThrottleKey`). No new `JobType`, `NotificationKind`, schedule, schema or environment
variable. The key keeps the plan's "review-digest:" name although the feature is a throttle, which a
comment says, so the rows stay greppable against the plan.

**Where the window is spent is the part worth writing down**, because the first cut spent it in the
wrong place. It is not taken in `prepare()`'s STAFF_NEW_REVIEW arm; the arm *names* it
(`Prepared.throttle` = key, limit, windowMs, reason) and `dispatch` takes it **last of all the
reasons not to send** — after the store's on/off override, after the recipient list, after the
suppression list — and at most once per job run, skipping the consume when a `NotificationDelivery`
row already exists for that jobId. Two defects that closes: a send whose transport failed spent a
second slot on the retry and came back SUPPRESSED, which the queue treats as success, so the review
generated *no* email at all while the log claimed one had been sent within the hour (the staff Retry
button took the same path, since it resets `attempts`); and a store that had switched the
notification off, or whose every recipient was suppressed, still spent its hour and read "another
new-review email was sent within the hour" instead of "Turned off in Settings › Notifications".

A held email is not a lost email: it is a `NotificationDelivery` row with status SUPPRESSED whose
`error` reads "Another new-review email was sent within the hour; the review is waiting in your
moderation queue and the next email will count it" — which the delivery log on Settings ›
Notifications already renders as the reason. The email that does go carries a line built from
`db.review.count({ storeId, status: PENDING })` — "N reviews are waiting for you, this one included",
singular "1 review is waiting for you, this one." — and a new merchant placeholder
`{{pending_review_count}}` is available in that notification's subject and intro, covered end to end
by a case that saves a subject using it and asserts the delivered subject carries the real count.
The remaining limit is one, not three: test sends from the notification editor go through `dispatch`
with sample data and no `throttle`, so they neither spend the window nor are stopped by it — which is
the merchant's way to prove the template works while an hour is spent. `ApiRateWindow` rows under
`review-digest:%` are ordinary limiter rows swept by the existing `sweepRateWindows()`; they carry no
FK to `Store`, so a deleted store's row can linger until the sweep, and a suite that sends a review
email should delete its own key.

**`webhook-fulfillment-topics`** (closes `unemitted-webhook-topics` and
`webhook-subscription-fine-print`). `EMITTED_TOPICS` is **23** and the `notYet(…)` count in
`src/server/modules/webhooks/topics.ts` drops from 23 to 21. Nothing else about the catalogue moved:
the Add-endpoint dialog, `webhookTopicSchema` and `createSubscription`'s guard all derive from
`EMITTED_TOPICS`.

Where each fires, and the ordering rules, which are the interesting part.
`fulfillments/update` fires from two places in `orders/operations.ts`: `updateTracking`, after the
tracking rows are rewritten, so the payload carries the number the merchant just typed; and
`cancelFulfillment`, **after** the `status: CANCELLED` / `displayStatus: CANCELED` write and before
`recomputeOrder`, because emitted any earlier the receiver is told about a cancellation over a payload
that still reads SUCCESS. `fulfillment_events/create` fires from `addFulfillmentEvent`, after the
`fulfillment.updateMany` status claim so the payload's `fulfillmentDisplayStatus` is what the row now
holds, and on **every** recorded event rather than only when the claim moved a row. All three sit
inside transactions that already existed, and each function already returns `done(storeId, orderId)`,
which kicks the queue after commit. **`orders/updated` still fires beside both**, deliberately:
Appendix M's rule is that a specific topic stands in for `orders/updated` only when no money column
moved, and neither of these is that case — a receiver subscribed to `orders/updated` must not go
quiet because a more specific topic now exists.

New builder `fulfillmentEventPayload(client, storeId, eventId)` carries id, fulfillmentId,
fulfillmentName, fulfillmentDisplayStatus, orderId, orderName, status, happenedAt, message, city and
country. `fulfillmentName` and `fulfillmentDisplayStatus` are two more than the plan's list named, on
purpose: the event row is the news while the fulfillment's own `displayStatus` is what the shipment
now reads, the two can
legitimately differ, and carrying the display status is what makes the "emit after the claim"
ordering rule observable and therefore testable. `fulfillments/update` reuses `fulfillmentPayload` —
one builder for create and update. Both topics have `SAMPLE_DATA`, so Send test and the endpoint
page's payload preview work for them, and the samples are now held to the **shared** deny-list:
`tests/unit/webhooks/topics.test.ts` iterates `NEVER_SENT` from `tests/support/webhook-secrets.ts`
instead of its own older, narrower literal, which was missing `codeHash`, `encryptedCode` and
`sessionToken`. No sample ever leaked one; the promise is now single. One sample-shape correction
rode along: FULFILLMENTS_CREATE's literal was missing `orderFulfillmentStatus` and `notifyCustomer`,
which the real builder does send, so both samples now come from one `sampleFulfillment()` factory
that matches the builder.

**The subscriptions cache has two windows, not one** — `WEBHOOK_CACHE_TTL_MS` (30 s) when the store's
cached topic set is non-empty and `WEBHOOK_CACHE_EMPTY_TTL_MS` (5 s) when it is empty. A brand-new
endpoint therefore starts receiving within about 5 s on another serverless instance instead of up to
30; a just-deleted one can still receive for up to 30 s, unchanged. The reason the short window is
affordable is that `load()` is bounded by **time, not traffic** — one load per store per process per
TTL however busy the writes are, since every `emitWebhook` on a cached store is a map lookup — so a
5 s empty window costs at most about 12 reloads a minute per store per instance. Stated precisely,
because an earlier draft of this sentence understated it about fourfold: a reload is **four** small
reads issued together (the subscriptions `groupBy`, the organization, the store and its primary
domain), so roughly 48 queries a minute rather than 12, and a miss on the order paths lands inside the
caller's transaction, one of which (`cancelFulfillment`) holds `lockOrder`'s row lock. The 30 s window
is kept for the non-empty case because that path already pays for the subscription read and the
payload build. The created-endpoint panel says so — "Real events can take a few seconds to start
reaching a brand-new endpoint. Send test doesn't wait for that…" — and it is create-only, rendered
by `SecretPanel` when its `isNew` prop is set: the same component is the rotate-secret panel on an
endpoint that may be months old and already receiving, where nothing about the cache applies, since
the signing secret is read from the row at delivery time. Send test bypasses the cache entirely and
remains the merchant's instant proof of life.

**A number to watch:** `EMITTED_TOPICS` (23) is now two under `MAX_SUBSCRIPTIONS` (25), and
`tests/integration/order-edit.test.ts` subscribes to every emitted topic on one store. Emitting three
more topics turns that test red with "A store can have 25 endpoints", a message naming neither the
test nor the catalogue — so the next wave that crosses 25 raises the cap or narrows that loop in the
same change. A comment on the constant says so.

Still not emitted, and why: `order_transactions/create` has no chokepoint (14 `orderTransaction.create`
sites across three modules), so it needs a `recordTransaction()` helper first and a payload that
strips `paymentDetails`, `accountNumber` and `createdByUserId`. The other twenty `notYet` topics have
no write path instrumented at all. And everything else in the fine-print entry stays out permanently
unless something subscribes — `includeFields`, `metafieldNamespaces`, `filter` (the three reserved
columns stay in the schema; dropping them is a migration for zero behaviour change, the same call
Phase 6 made for the two reserved `JobType` values), per-subscription `apiVersion`, custom headers,
per-endpoint auth beyond the HMAC, batching, compression and ordering. Replay stays out because it is
impossible as designed rather than merely unbuilt: `runWebhookMaintenance()` deletes SUCCEEDED
deliveries after 7 days and everything after 30, so there is no past to replay from. Receivers dedupe
on `X-Shopcraft-Event-Id`, which `deliver.ts` keeps stable across retries.

### Group 2 — carts that follow the shopper, prices that follow the market

**`cart-merge-on-login`**. On a successful storefront code sign-in, `completeCustomerLogin` calls
`adoptCartOnLogin`, which folds the customer's most recent *other* ACTIVE cart into the cart this
browser holds (`mergeCartsForCustomer`) and then links that cart to the customer with
`syncCheckoutCustomer`. No environment variable, no schema change: `CartStatus.MERGED` and the index
the read uses already existed. **Linking at login is itself new behaviour**: `Cart.customerId` used
to be written only by the checkout page, so a merge could only ever have found a cart that had
already reached checkout. Logging in now links earlier in the funnel, which is what makes a later
login in a third browser able to find the cart at all.

**A cart whose card payment has moved past cancelling is never a merge loser.** `retireOpenPayment`
now answers a boolean — false for `processing`, `succeeded`, `requires_capture` and for the "already
being processed" refusal — and the checkout module exports that answer as
`settleCartPayment(storeId, cartId)` for any caller about to take a cart's stock or gift card money
away. The merge calls it first and returns null, touching nothing, when it says no: those holds are
owed to the order the Stripe webhook is about to place, and releasing them would have let
`placeOrder` spend the gift card a second time and route a paid order's lines from stock another
buyer may have taken. `stripePaymentIntentId` is not a usable discriminator for this — `retireIntent`
cancels at Stripe and never clears the column.

**The order the merge writes in** is the other decision worth recording. The losing cart gives its
stock and gift card money back *before* the fold (it is usually holding the very units the fold asks
for), but it is only spent *after* it: one update at the end sets `MERGED`, clears `customerId` and
both intent columns, and each line is deleted from the loser as it is folded. So a fold that stops
part-way leaves an ACTIVE, still-linked cart holding exactly what did not come across — still the
cart the other browser's cookie points at, still selectable by the next login — instead of stranding
lines on a MERGED, customer-less cart nothing can reach. It also makes a re-run idempotent for
untracked lines, and the error path logs the store, both cart ids and how many lines moved and
remain, so the swallow in `adoptCartOnLogin` is not the only record. What is left on a merged cart is
therefore exactly what did not come across: the folded lines are gone, the dropped (no longer
sellable) and clamped-out ones remain, which is the readable record of what the shopper lost.

**The merge is not atomic with its own stock check, by design and stated in the code.**
`assertSellable` — now a wrapper over a private `sellableCeiling()` answering the same question as a
number, with the same reads, throws and wording for every existing caller — reads through the
module-level Prisma client, not a transaction client, exactly as `addToCart` always has. A merge can
oversell by a race with another buyer, never by arithmetic; the checkout's own reservation, which
locks the stock rows, is where that is caught. A folded line's `attributesKey` is derived from the
normalized attributes exactly as `addToCart` derives it, not copied off the row, so a line stored
before or outside the normalizing path self-heals on the way across rather than arriving as a line the
next add-to-cart cannot find — and a gift line addressed to one person never silently merges with one
addressed to another. A cart carrying `draftOrderId` is never chosen as a loser; that clause is
forward-looking, nothing writes `Cart.draftOrderId` today, and the code says so.

A pleasant side effect worth recording: a merged cart drops out of abandoned-checkout recovery mail,
because `scheduleAbandonedCheckoutEmails` filters `status: "ACTIVE"`.

**`campaign-market-pricing`** (closes `campaign-market-pricing-in-email`). A campaign's featured block
is priced per recipient through `pickMarket` + `marketPrice`. **Only the price adjustment is applied,
not the display currency** — the market's `priceAdjustmentBps` and nothing else. A market's
`displayCurrency`/`displayRate` presentment is **not** applied, so every campaign email prints
amounts in `store.currencyCode`: a market that only re-denominates changes nothing in an email, while
a market that adjusts prices changes every quoted number. That is the fourth of the six things a
reader would otherwise rediscover, and it is the reason the editor's copy could not simply be
deleted.

**The recipient's country comes from their saved default address only**
(`Customer.defaultAddressId` → `CustomerAddress.countryCode`). A recipient with no default address, or
one whose address has no country, keeps the base prices. **No IP country is used**, deliberately:
nothing about the price changes between the moment a campaign is queued and the moment it sends.
**And the email must not be described as matching the page.** The storefront routes by the
market-country cookie, then `x-vercel-ip-country`, then the store's own country, and never by the
saved address; the editor's warning also fires for presentment-only markets, where the email prints
store currency and the page prints the market's. So the editor now reads: "Each subscriber is quoted
the price for the market their saved address is in. A subscriber with no address on file sees your
base prices, and every email prints your store currency — a market that only changes the currency
shown changes nothing here. The page they land on is priced for wherever they are browsing from,
which need not be the address on file." It is still gated on `hasRepricingMarket(storeId)`.

**The per-recipient cost claim was false in the plan and is corrected here.** Prisma loads a nested
relation as its own SELECT (no join strategy is enabled on this client), so `defaultAddress` on the
per-recipient customer read would have been one extra round trip per email on the app's one
deliberately one-by-one loop. The country map is read once per batch in `recipientCountries` beside
`routableMarkets`: **two extra queries per batch, none per recipient**, and nothing at all for a
campaign whose block is NONE. A test pins that exactly one `db.customer.findMany` per batch selects
`defaultAddress`. Previews and test sends show base prices: `SAMPLE_RECIPIENT` carries
`countryCode: null` and both preview callers pass an empty markets list, so a merchant proofreading
the editor sees their own catalogue price however many markets the store has.

Shape change worth recording: `campaignBlockView` now returns `CampaignBlockSource` (raw integer
minor units) instead of the formatted `CampaignBlockView`, and `buildCampaignEmail` is still
synchronous, taking the block source and `markets: RoutableMarket[]` as two more arguments.
`src/emails/templates.tsx` is unchanged by this item on purpose — it belonged to group 1 this wave.

**`metafield-value-editors`**. Custom data can now be filled in on three more owner types — the shop
(Settings › General, below "Store details"), a location, and a draft order (the right-hand column of
the draft editor) — the same three lines each, `loadMetafieldCard(store.id, TYPE, id)` plus
`<MetafieldsCard settingsHref=…>`, so the count of render sites went **from four to seven**. No
server module was touched: the value services are generic over the owner type, `ownerExists` already
answered for all three (SHOP's existence being `ownerId === storeId`, the one owner id in the app that
is not a row of its own table), and the write permission is table-driven through `ownerResource` —
LOCATION and SHOP need `settings:write`, DRAFTORDER needs `orders:write`.

**`available` on an owner type now means exactly one thing: there is an admin page that renders the
metafields card for it.** `tests/unit/metafield-owner-pages.test.ts` holds the flag to that meaning
with a hard-coded owner → page map read from source, and fails four ways. The Custom data list's
wording moved with it: an unavailable owner reads " · no place to fill these in yet" rather than
" · no admin pages for this resource yet", because a variant *does* have an admin screen (the product
form's variant dialog) and what it lacks is a place for its custom data. PRODUCTVARIANT is now
`available: false`, so Settings › Custom data shows Variants with the "Coming later" badge the page
already renders. Two consequences: `/settings/custom-data/variants` (and its `/new` and `/[id]`
pages) now `notFound()`, because those pages have always refused an unavailable owner; and a store
that already created variant definitions keeps them — the rows stay, still counted on the Custom data
row, their values still deleted with the variant — but they cannot be edited or deleted from the UI
until a variant editor exists.

Two placement rules that are not obvious from the diff. **The metafields card on a COMPLETED draft
order is not read-only**: it passes the page's plain `canWrite` (`orders:write`), which is exactly
what `saveMetafieldValuesAction` checks. A completed draft's contents are frozen server-side — the
module refuses the edit, the invoice and the completion — but its custom data is merchant notes and
the service allows them, so the page no longer presents a lock nothing enforces. And the draft
editor's metafields prop is **optional and omitted on `orders/drafts/new`**, because an unsaved draft
has no id to hang values on; for the same reason the location page renders no card while
`id === "new"`. The location card is a sibling of `<LocationForm>` inside a container that repeats
AdminPage's width, because the form owns the page frame and its save bar, and the shared card's empty
state is worded per owner — the shop, being a singleton, reads "Add a definition to keep your own
fields on the store itself" rather than "to give every one of these the same extra field".

**`theme-account-template`** (closes `theme-templates-not-editable`). The signed-in account page is
a theme template: `CUSTOMERS_ACCOUNT` is the **twelfth** template kind the app writes
(ThemeTemplateType still carries 17 values; five remain unwritten), and it appears in the theme
editor's Template select as "Account". **Only the page body is themed** — `AccountShell` (greeting,
Orders/Addresses/Profile/Reviews nav, Log out) still frames the page in React and is not a section.
The new section type is `main-account`, name "Order history", `enabledOn: ["CUSTOMERS_ACCOUNT"]`,
with no settings of its own; being a `main-` section, the editor will not let it be added twice.
`RenderContext["page"]` gained an `account` field (`{ orders, page, pageCount, total }`): the page
runs `requireCustomer`, reads the orders and hands them over, because nothing inside a section may
decide who is signed in.

**A security note the appendix should carry: the editor's preview of the account template draws
invented orders, not the store's own.** The preview route is gated on `content: ["read"]` alone,
`content` and `orders` are independent permission statements, and every order row carries
`statusPageToken` — the bearer credential the session-less order-status page authenticates on —
straight into the preview's hrefs. Previewing real rows would have handed a content-only staff member
a customer's order history and a capability secret. `previewPageData("CUSTOMERS_ACCOUNT")` returns
three fabricated rows (paid/unfulfilled, fulfilled, cancelled) in the store's currency with plainly
fake `sample-order-N` tokens. It is still the one kind that never answers `missing`, because there is
nothing a merchant could add to make it previewable.

Existing stores need no migration or backfill: their theme has no `ThemeTemplate` row for the new
kind, and both `loadEditor` and `loadPublishedTheme` fall back to `DEFAULT_TEMPLATES`, so the
merchant's first save upserts the row; new stores get it from `installDefaultTheme`. CUSTOMERS_LOGIN
is cut for a concrete reason rather than for size: wave A put a conditional "why we are asking"
banner on the login page (`loginRequiredForCheckout`), and moving that page into a section would
either lose the banner or make a theme section read a checkout setting.

### Group 3 — a shopper's own reviews, stock held for a draft, a shipment moved

**`customer-reviews-and-one-tag-fewer`** (closes `review-customer-cannot-edit` and
`review-publish-cache-tag`).

*The customer's own reviews.* `/account/reviews` is a new storefront route: the account area now has
**four** sections (Orders, Addresses, Profile, Reviews) while `AccountPath` holds **five** values, the
fifth being `/account/reviews` — `/account/login` is a path and not a section. It is deliberately not
themed, unlike `/account`: the orders page is the CUSTOMERS_ACCOUNT template, a customer's own reviews
are a plain list. A customer may rewrite the rating, headline and body, or withdraw the review. A
rewrite sends the row back to PENDING and clears `publishedAt` (the `Review_published_pair` CHECK
requires the pair to move together), so it leaves the product page until staff publish it again —
published words cannot be swapped for different ones without the merchant seeing them. A withdrawal
deletes the row, which is also what frees the one-per-product slot. Two decisions worth writing down:
a rewrite **clears** `moderatedByUserId` (the row is unmoderated again) and **keeps** the store's
reply if there is one — staff wrote those words and only staff take them back, and they see the reply
beside the new text in Products › Reviews before publishing again. The ownership rule, for anyone
extending this: `Review.customerId` is the only proof, matched as `(id, storeId, customerId)`, never
the email; no Server Action takes a customer id, because `asCustomer` resolves the store from the
request host and the customer from the session; and an empty customerId is refused before the query,
because `where: { customerId: undefined }` is a filter Prisma drops. Two new PRODUCT `Event` actions,
`review_revised` and `review_withdrawn`, both attributed to the app exactly like `review_submitted` —
`Event.action` is a free string, so no enum value and no migration.

Out of v1, each with its reason: editing `authorName` or `email` (the identity the moderation queue
trusts), any edit for a review left while signed out (no `customerId` to prove ownership, and an
emailed token is a whole auth surface), an edit history, and any staff notification that a review
changed — the queue's PENDING badge is the signal. One more is a Cache Components consequence rather
than a choice: **the product page still shows the full review form to a customer who has already
reviewed that product.** That section is a cached render that reads neither cookies nor headers, so it
cannot know who is looking. What it does now is fail usefully — the refusal reads "You've already
reviewed this product. You can edit or remove your review in your account."

*One cache tag fewer.* **`tags.reviews(storeId)` is reserved and passed to no `cacheTag`** — the third
of the six things a reader would otherwise rediscover. Publishing one review used to expire the cached
review summary of every product in the store, because both storefront reads carried the store tag and
`invalidateReviews` fired it, while no store-wide read exists. Both reads now carry only
`tags.productReviews(productId)` and `invalidateReviews(storeId, ids)` expires only those products.
The key is kept in `src/server/cache.ts` for the store-wide review list that does not exist yet — the
same call Phase 6 made for the reserved `JobType` values — and `invalidateReviews` keeps its `storeId`
parameter, so its external caller in `customers/mutations.ts` is unchanged.
`tests/unit/reviews-cache-tag.test.ts` fails if any file under `src/` ever passes `tags.reviews` to
`cacheTag` again: the reservation is what makes the removal safe to keep. **The lesson is worth more
than the feature.** That guard shipped reading each `cacheTag(` call only as far as the first `)`, so
`cacheTag(tags.productReviews(productId), tags.reviews(storeId))` — the likeliest re-add, and the
exact shape of the deleted code with its arguments swapped — was invisible to it, and the file's own
self-check read the same truncated text and was satisfied. It now reads the whole call with balanced
parentheses and pins its own reader against six positive and five negative decoys. A source-scanning
guard needs a test of the scanner, not only of the thing scanned.

**`draft-order-inventory-hold`**. `DraftOrder.reserveInventoryUntil` has a writer at last: a "Reserve
stock until" date control in the Stock card of the draft editor's right column. `claimOpenForCart` is
now `claimOpen`, taking `{cartId}` or `{draftOrderId}` and composing its UPDATE with `Prisma.sql` so
each owner is claimed by its own indexed equality — the groundwork index is exactly what the draft
claims and releases read by — and `reserveForDraftOrder`, `releaseDraftOrderReservations`,
`consumeDraftOrderReservations` and `retimeDraftOrderReservations` sit beside the cart trio. No schema
change of any kind beyond groundwork's index. Appendix D's row "Draft order with
`reserveInventoryUntil` → `available −q`, `reserved +q`, RESERVATION_CREATED" is true as written; the
ledger's `referenceDocumentUri` for it is `draft_order:<id>`, a new prefix beside `cart:`, `order:`,
`fulfillment:`, `refund:` and `reservation:`.

**A date-only control means the hold runs through the end of that day, UTC**: the stored instant is
`<date>T23:59:59.999Z`. The precedent in this tree is `AccessToken` expiry (`expiryFromDay`). **Gift
cards take the other route** — they store midnight and add a day when reading — so nobody should
write "the same rule gift card expiry uses": the two store opposite ends of the same day. Because the
stored instant is the end of the named day, *today* is an acceptable choice, which is where this
differs from gift cards' "Choose today or a later date"; only a **changed** date must be in the
future, so a draft whose hold lapsed can still be saved. A tracked DENY line short of stock refuses
the whole save ("<Product> (<Variant>) doesn't have enough stock to reserve.") and nothing is held —
the transaction rolls back, so a brand-new draft is not created either — while a CONTINUE line holds
regardless, as at checkout.

**The boundary this feature ships across is worth stating once for every schema like it.**
`saveDraftOrderAction` parses `draftOrderInputSchema` and hands `saveDraftOrder` the parsed **output**,
which parses the same schema again. **Every transform in that schema must therefore be idempotent.**
`reserveInventoryUntil` was not — a `Date` is neither `""` nor a string date — so the first date a
merchant picked threw a raw ZodError out of the Server Action and no draft was saved, while every
integration case passed, because they called the service with a raw string. The union now carries a
`z.date()` arm. Gift cards have the identical schema shape and are safe only because their service
takes the parsed output type and never re-parses; that is an accident of that call chain, not a rule
the code states.

**The column says what is held, not what was typed.** `syncInventoryHold` reports the date it actually
honoured and `saveDraftOrder` stores that, so a draft with nothing reservable in it — only custom
lines, or only untracked variants — produces no allocations, stores no date, and its card does not
offer to clear a reservation that was never taken. The one case where a stored date outlives its hold
is deliberate: a lapsed hold keeps its date as history until the merchant clears it and sets a new
one. `releaseExpiredReservations` needed no change, because the statement deliberately reads no draft
id and a lapsed draft hold comes back referenced `reservation:<id>`; the consequence worth writing
down is that a draft's lapsed rows count **one each** in the number that function returns (a cart's
count once), so the cron figure is a maintenance number and not a count of anything. `placeOrder`
consumes a draft's hold alongside the cart branch, merging into the same `consumed` map, so the
existing "commit the remainder from `available`" split and the leftover give-back loop already serve
both paths — and a draft with no hold claims no rows and gets an empty map, which is what makes every
pre-existing draft complete exactly as before. **Deleting a draft releases its hold before the row
goes**: `InventoryReservation.draftOrderId` cascades, so deleting first would drop the rows with the
units still missing from `available` and nothing left to say where they went. Two new DRAFT_ORDER
activity actions, `stock_reserved` and `stock_released`, and `invalidate(tags.products(storeId))`
whenever stock actually moved, because a hold takes units out of what the storefront sells from. A
COMPLETED draft's Stock card no longer claims a live hold: completion turned the reservation into the
order's committed units, so it reads "Stock was reserved … ; completing it moved those items onto the
order".

`DraftEditorState` gained `reserveInventoryUntil: string | null` ("YYYY-MM-DD"), and `DraftEditorProps`
gained `today: string`, passed by both pages that render the editor as `isoDate(new Date())`: the date
control's `min` is computed on the server, the way the two gift card screens do it, because
`DraftEditor` is a client component that is still server-prerendered and a browser clock would emit a
different `min` on hydration for a few hours of every day. It is the UTC day, because that is the
calendar the service validates against.

**`fulfillment-relocate`** (closes the re-routing half of `fulfillment-scheduling-and-routing`).
`moveFulfillmentOrder(storeId, fulfillmentOrderId, locationId, actor)` moves one shipment to another
of the store's active locations and moves the units it still holds with it, in one transaction:
`lockOrder`, re-read under the lock, `lockStockRows`, then per tracked line a `moveInventory` pair
(old location `committed −q` / `available +q`, reason ORDER_LINE_REMOVED; new location
`available −q` / `committed +q`, reason ORDER_PLACED) sharing one `groupId` and
`referenceDocumentUri: order:<id>`. No schema change: `OrderEvent.action` is a free string, so
`fulfillment_relocated` needed no enum, and both inventory reasons were already in it.

**What a move refuses, all of it under the order lock**: a cancelled order; any unreleased hold
("Release the hold before moving these items to another location"); status CLOSED, CANCELLED or
IN_PROGRESS; **any** `Fulfillment` row for that shipment, cancelled parcels included — deliberately
the stricter reading of "nothing has shipped from here", because units once packed at the old shelf
are a restock decision rather than a re-route; PICK_UP, because where a buyer collects is the delivery
method's promise and not a routing choice; and a target that is the same location, deactivated, or
another store's. A later wave that wants a re-route after a cancelled parcel should relax exactly one
clause (`fo._count.fulfillments`) and say so. **What it deliberately does not check is stock at the
destination.** A re-route is what a merchant does because the counts were wrong, so refusing on the
counts would refuse the case the control exists for; the move can leave `available` negative at the
target, which reads on the Inventory screen exactly like an oversold order. Two related facts: the
units that move are each line's `remainingQuantity`, so a refund or an edit that already took units
off cannot move them twice, and an untracked item travels with the shipment and moves no counts at
all.

**Webhooks, stated correctly**, because a receiver's owner would otherwise be misled: a relocation
emits exactly one ORDER topic — `orders/updated` — plus the `inventory_levels/update` that every stock
move emits, one per location per tracked line, so two for a single-line move. `recomputeOrder` would
have emitted no ORDER topic by itself, since a move changes none of the columns `emitOrderTransition`
watches, so the service emits `orders/updated` explicitly the way a note or a tag edit does, and the
`once` key keeps it to a single delivery. Also worth documenting for receivers: the order payload
carries parcels (`fulfillments`) but no fulfillment orders, so nothing in the body names the new
location — the event is the receiver's cue to re-read. Adding the assigned location to the order
payload is a payload change nobody owned this wave. There is no Admin API endpoint for re-routing
either: it is an admin-screen action only, and nothing else in the tree writes `assignedLocationId`
after order creation.

**The control shipped dead, and the fix is a rule.** The order page's fulfillment-order card gains
"Move to another location" beside "Hold fulfillment", drawn only when there is somewhere to move to;
the view model decides that (`moveTargets`) using the service's own rules on data the page already
holds, and the service re-checks every rule under its lock, so a stale page gets a refusal rather than
a silent move. But the page never passed `locations`, every card got an empty list, and the suite was
green because its own helper passed what the page did not. `locations` is now a **required** option on
`buildOrderView`, so `tsc` names any caller that forgets it: an omitted list is a page that forgot to
read them, not a one-location store. **A view-model option that silently degrades to "draw nothing"
must be required, not optional.**

**Scheduling was cut, and the two dead banners are now deliberately dead** — the second of the six
things a reader would otherwise rediscover. Writing `FulfillmentOrder.fulfillAt` still has no
producer, so SCHEDULED remains unreachable and both SCHEDULED banners in `fulfillment-order-card.tsx`
(the "Scheduled to fulfill on …" line and "Items can be fulfilled on the scheduled date") stay dead
code on purpose. Scheduling would need a `SCHEDULE_DUE` maintenance pass — a new claimant on the cron
route for a feature no screen asks for. The engine arms for it already exist in
`src/lib/commerce/order-status.ts`.

**`order-edit-add-shipping-line`** (closes the adding half of `order-edit-shipping-lines`). The edit
screen can now put **one** postage charge on a placed order, at a price the merchant types, under the
same `orders: ["write"]` permission an item addition needs — no refund permission, because nothing
goes back. It is written in the edit's first transaction as a custom `ShippingLine`: `custom: true`,
`source: "platform"`, `deliveryMethodType: SHIPPING`, no `shippingRateHandle`, no `code`, with
`originalPrice = discountedPrice = currentDiscountedPrice` and its own `TaxLine` rows carrying
`orderId` as well as `shippingLineId`. No schema change and no migration: everything it needed was
already on `ShippingLine`.

**Three orders refuse it outright**, and the screen says so before the control is offered (the plan
carries `shippingBlocked`, so the card shows the reason instead of an input): an order carrying a
SHIPPING-class `DiscountApplication`, because re-evaluating a free-shipping discount against a new
line is what would corrupt the allocations the refund engine prorates against; an order that already
carries more than one shipping line, because `deliveryPlan` and `taxAddressOf` both read
`shippingLines[0]` and a third line has no owner; and a PICK_UP order, which has no postage.
**Consequence worth recording: an order can now legitimately end up with two shipping lines** (the one
it was placed with plus one an edit added), so `EDIT_INCLUDE.shippingLines` is ordered by id ascending
and `shippingLines[0]` stays the line the order was placed with — the delivery plan and the tax
address must never be decided by a charge an edit added.

**The money.** Adding postage of P with tax T moves **both twins**, the way Appendix Q's "Totals" rule
moves them for an addition: `totalShippingPrice` and `currentShippingPrice` by P, `totalTax` and
`currentTotalTax` by T, `totalPrice` and `currentTotalPrice` by P + (taxesIncluded ? 0 : T). No
line-item column moves. That is what keeps
`totalPrice = subtotalPrice + totalShippingPrice + (taxesIncluded ? 0 : totalTax)` true and the order
page's payment card rows summing to the Total it prints; an integration case pins both identities. The
typed amount is capped at 1,000,000,000 minor units — the project's own money ceiling — because every
column it reaches is an INTEGER and a larger figure previewed fine and then died on a Prisma P2020 that
`guarded()` rethrows. The postage is counted inside the edit's added half (`OrderEdit.addedSubtotal`,
`addedTax`, `addedTotal` include it, and `amountDue` is items plus postage), which is deliberate and
load-bearing: the order page offers "Mark as paid" on an already-paid order only when some edit has
`addedTotal > 0`, and Mark as paid collects the charge to the cent. **Tax** is `computeTax` at the
order's stored `taxesIncluded`/`taxExempt` and the address the order was taxed at (Appendix H: pickup
→ shipping → billing → store), using the **store's** `taxShipping` setting. There is no per-order
shipping-tax column, so a store that turns `taxShipping` off after an order was placed will add
untaxed postage to it — the same shape as the existing "an edit after a rate change can leave two rates
with the same title on one order".

**The customer email adds up.** `ORDER_EDITED` builds its "Added to your order" list from
`OrderEdit.lineItems`, and a `ShippingLine` carries no column saying which edit wrote it — so the
postage is named by the same arithmetic the timeline entry uses, `OrderEdit.addedSubtotal` less the
added line items' own `discountedTotal`, and listed as a "Shipping" row so the list sums to the figure
beneath it. The sentence now reads "… is still to pay for what was added to your order" rather than
"for the items that were added", which a postage-only edit asserted over an empty list — by default,
because the notification checkbox is on whenever the order has an address. The row is titled "Shipping"
rather than by the merchant's own title, which is the one thing the arithmetic cannot recover; the
resumed edit's timeline entry has the same shape ("Order edited: added shipping ($6.00 owed)"), exact
in money and missing only the name. A mixed edit reads e.g. `Order edited: added 1 × Mixed Mug,
shipping "Next day" ($16.00 owed); removed 1 × Mixed Tee ($25.00 refunded)`.

**A resumed edit, and the rule the screen must keep.** A resume writes the added half no second time,
so a request still carrying a shipping charge is refused with "Part of this edit is already saved, so
a shipping charge can't be added to it" — the same rule an item picked after the refusal gets, and for
the same reason. **The Shipping card is therefore drawn on a resume whenever the draft still holds a
charge**, showing the charge and its remove button, because hiding it removed the only control that
could clear an error the merchant is told to clear: an error that never clears, a Save that never
enables, and a page whose only escape was a reload. The added-items card was already drawn on a resume
for exactly this reason. Relatedly, the refusal names what was written: when the refund half is
declined after the added half committed, the message appends "The items you added are already on this
order; …" only when items were written, and "The shipping charge you added is already on this order;
…" for a postage-only edit — the service carries `wroteAdditions: "items" | "shipping" | null` rather
than a boolean for this. The `order_edits/create` payload is unchanged in shape: `addedSubtotal` /
`addedTax` / `addedTotal` now include the postage while `addedLineItems` still lists only line items,
so a subscriber adding up `addedLineItems` will not reach `addedTotal` on an edit that charged
postage.

### The gate, and how the wave was reviewed

At `d2908a1`, the wave's last code commit: `pnpm typecheck` and `eslint` clean, vitest **92 files /
2113 tests**, `pnpm build` passes and `prisma migrate diff` is empty. This document's own commit
adds twenty-two cases, in four checks, to `tests/unit/docs.test.ts` and no files — they check the
reconciliation below, because an entry left in Appendix V's Wave B list reading as though it still
waits is how the next wave re-plans work that already exists. The Playwright suite is **87 tests**,
85 before the wave — `tests/e2e/metafield-owner-cards.spec.ts` and
`tests/e2e/account-reviews.spec.ts` are new. Groups 1 and 2 each passed the browser suite in one run
(85/85, 86/86). **Group 3 did not, and this appendix should not say it did:**
`tests/e2e/settings-markets.spec.ts` timed out once waiting 30 s for the header search dropdown,
because that is usually the run's first hit on the suggest route and the gate clears the Turbopack
dev cache first, so the wait covered a cold compile; a failed chrome-settings test stops the
dependent chrome-exclusive and chrome-alone projects, so five specs did not run. The spec passes in
15 s warm, its first-hit wait now allows 90 s (the neighbouring first-hit page wait already allowed
60), and the five held-back specs were then run one project at a time and pass.

Across the wave the skeptics raised **45 findings the fixers applied** — 2 in groundwork, then 15, 13
and 15 by group — **none refuted**, one coverage gap accepted and written down, plus one lead fix
after group 1 (the collection editor's 250-row window) and two blockers in group 3 that the builders'
own green tests hid: the draft-order date that could not be saved from the admin while every test
passed a raw string, and the move control that never rendered while every `moveTargets` assertion
passed.

**One more defect, found by this document's own gate and fixed in its commit.** The full vitest run
that closes the docs item went red on `tests/integration/order-edit.test.ts` — "keeps the admin's
payment card adding up" — then green alone and green on the next full run, which is the signature of
an unordered read rather than of a flaky test. `order-edit-add-shipping-line` made it legitimate for an order to carry
**two** shipping lines and ordered them in the edit's own read (`EDIT_INCLUDE`), but every other load
of the relation was still bare: the order page's `getOrderDetail`, the order list's `take: 1`, the
storefront's order-status read, the refund context, the order webhook payload and the order emails.
Postgres returns a bare relation in heap order, and under the parallel suite other files' deletes free
earlier pages, so the added "Courier" row could sit physically before "Standard". Nine places say
`shippingLines[0]` and mean *the delivery this order was placed with* — the order list (its query and
its page), the order page's fulfillment card, the fulfill page, the packing slip, the order emails,
the order-status page, and the edit's delivery plan and tax address — so after an edit any of them
could have named the added postage as the delivery method.
Every load now states `orderBy: { id: "asc" }` (ids are UUIDv7, so that is creation order), and
`tests/unit/shipping-lines-order.test.ts` holds the rule with a source scan over `src/`: a bare
`shippingLines: true`, or a relation argument with an `include`/`select`/`take` and no `orderBy` of
its own, names the file and fails; writes, type literals and payload maps are not loads. The scan's
first catch was itself — a greedy reduction hid an `orderBy` written between two nested objects — so
that shape is one of its pinned decoys. With it the suite is **93 files / 2138 tests**, green on two
consecutive full runs.

### Known gaps, said out loud

Deferred with a reason, and none of them blocking:

- **The five Wave B items that still wait** — `webhook-dns-rebind`, `order-edit-no-auto-charge`,
  `sitemap-pagination`, `menu-metaobject-link` and `appendix-a-unverified` — each restated in
  Appendix V with the v1 its verifier carved and the reason it waits, re-audited at the top of this
  wave. Two are hard environmental blocks (empty Stripe keys; the open web), one is blocked on a
  prerequisite that is its own feature plus a migration, one is a by-design decision with its trigger
  named, and one would trade a documented cache property for an unreachable ceiling.
- **Merged carts are swept by nothing.** `runCartCleanup` deletes only ACTIVE carts and its own
  comment says MERGED and EXPIRED are somebody else's states to own. A retention pass for them is a
  known gap rather than an oversight, and wave B made more of them.
- **A dropped or clamped line in a cart merge is not reported to the shopper.** The login succeeds
  silently; what did not come across stays readable on the merged cart, but nobody is told.
- **Nothing renders the live account page from a published, merchant-edited CUSTOMERS_ACCOUNT
  template.** `tests/integration/theme-account.test.ts` proves the document round-trips through
  `saveDraft`/`publishDraft`/`loadPublishedTheme` and `tests/e2e/customer-accounts.spec.ts` proves the
  DEFAULT template renders; the composition of the two is unexercised. The path was read instead and
  is right (`render.tsx` picks `ctx.theme.templates[kind] ?? DEFAULT_TEMPLATES[kind]`, and the theme
  module seeds from `DEFAULT_TEMPLATES` before overlaying rows). Closing it wants a Playwright that
  edits and publishes the demo store's live theme, which is a shared-fixture mutation with no safe
  restore; rendering the section in vitest is not an option, because `RenderSections` pulls
  `next/link` through an RSC tree. The honest record is this line.
- **The admin collection editor still cannot show or reorder products past its first 250.** It keeps
  them now rather than dropping them, and says how many it is not showing, but paging that screen is
  unbuilt — and the window is computed at save time, so a membership change by somebody else between
  load and save shifts which rows count as unseen.
- **A CUSTOM collection of more than 5000 products cannot be replaced over the API at all**, and the
  answer's `products` display array stops at 250 whatever the collection's length, so a client reads
  the rest one product at a time.
- **`order_transactions/create` is still reserved and unemitted**, and so are twenty other topics. The
  first needs a `recordTransaction()` chokepoint and a payload that strips three fields; the rest have
  no write path instrumented at all.
- **`EMITTED_TOPICS` is two under `MAX_SUBSCRIPTIONS`.** The next wave that emits three more topics
  turns `tests/integration/order-edit.test.ts` red with a message naming neither the test nor the
  catalogue.
- **Comments, and the `Comment` model behind them, stay unbuilt.** The admin no longer offers the
  setting; the schema still carries the model and its status enum with no reader and no writer, by
  design.
- **Variant custom data has nowhere to live.** PRODUCTVARIANT is `available: false`, definitions
  already created stay and are still counted, and they cannot be edited or deleted from the UI until a
  variant editor exists.
- **A relocation can leave `available` negative at the destination**, on purpose, and no order payload
  names the new location — the receiver's cue is `orders/updated` and a re-read.
- **Removing a shipping line through the edit screen is still unbuilt.** Over-charged postage comes
  back through the refund screen's shipping rows, which has always worked; re-rating against
  Appendix G, changing `deliveryMethodType` or `pickupLocationId`, and editing an existing line's
  price in place all stay out.
- **A campaign email prints the store's currency whatever market the recipient is in.** Only
  `priceAdjustmentBps` is applied; a market that only re-denominates changes nothing in an email,
  while the landing page it links to is priced for wherever the reader is browsing from.
- **A lapsed draft hold keeps its date as history**, and is not silently re-taken; a draft's hold is
  not re-taken when its lines change either — completion reconciles the difference in both directions.

## Appendix X — Sign in with Google

The owner asked for one thing, in four words: "make sign in with google". What shipped is **Continue
with Google on the platform's login**, for merchants and staff only — on `/login`, on `/signup` while
sign-ups are open, and on an invitation page for somebody who has no account yet. Storefront
customers keep their email codes and never see it. It is **opt-in by configuration**: two variables,
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and the provider exists only when both are set. With
neither, there is no provider and no button, the Google endpoints answer that there is no such
provider, `/login` ignores `?error=` and `/api/auth/error` is Better Auth's own page, as they were;
with one, the boot check names the missing half (`checkEnv`) and the feature stays off. (Two things
changed for everybody regardless, both below: `safeNextPath` is stricter, and a password reset signs
out every session.)
The decision is `googleCredentials(env)` in `src/lib/google-sign-in.ts`, pure over an env record like
the rest of `src/lib/env.ts`. `auth` builds the provider once, when the server starts; the pages ask
the same function on the server after their request-time reads, so what they see is the running
server's environment and never the build's. The client never reads either value.

**No column, no migration and no dependency.** `Account` has carried `accessToken`, `refreshToken`,
`idToken`, both expiries and `scope` since Phase 0 — Better Auth's own shape — and the provider is the
one inside the installed Better Auth 1.7.4 (`@better-auth/core/dist/social-providers/google.mjs`).
Everything below was read in that source before it was relied on.

### Where each rule lives, and why there

**One seam holds all three sign-in rules: Better Auth's `user.validateUserInfo`.** It is not obvious
from the call site why, so the path is written down. A Google callback ends in one of three ways
(`node_modules/better-auth/dist/oauth2/link-account.mjs`), and the hook fires, before anything is
written, on each: `create-user` (nobody has the address; it runs inside `internalAdapter.createUser`,
before the insert), `link-account` (the address has a user and Google is about to be linked to it;
before the account row) and `sign-in` (Google is already linked; before the tokens are refreshed and
the session is created). A refusal is `{ error, errorDescription }`, which the callback turns into a
redirect to the sign-in's `errorCallbackURL` with `?error=<code>`. The alternatives each miss one:
a `hooks.before` path check runs before the callback has talked to Google and cannot know the
address; `databaseHooks.user.create.before` never fires for somebody who already exists; the
provider's `disableSignUp` / `disableImplicitSignUp` are read once at boot while
`PLATFORM_SIGNUP_MODE` is read per request, and neither can let an invited person in. The validator
judges only `source.method === "oauth"` and answers nothing for any other, so the password sign-up,
a store's login code and the seed are untouched; `platform-hardening.test.ts` runs green beside it.
One property of the seam is worth knowing before anyone calls `internalAdapter.createUser` by hand:
with a validator configured, `createUser` refuses outright (`validation_context_missing`) outside an
endpoint context. Every caller today is inside one — the seed goes through `auth.api.signUpEmail`,
which `dispatchAuthEndpoint` runs in an endpoint context like any HTTP call — and the test fixtures
write users through Prisma, which no Better Auth hook sees. The builder read that rather than ran it,
so the lead pinned it: a case in `tests/integration/google-sign-in.test.ts` calls
`auth.api.signUpEmail` with no request behind it, in invite mode, and finds a staff user created.

- **Invite-only (`create-user`).** Open, or a pending, unexpired invitation for the address — the
  same `pendingInvitationFor` the `/sign-up/email` gate uses, so the same `lower() = lower()` and never
  `ILIKE`; a test signs in as sixteen underscores and as `%-<run>@example.com` against a real
  invitation and gets nothing. Refused: `signup_invite_only`, and no user, account or session.
- **An address Google has not verified (`create-user`).** Refused in either mode as
  `provider_email_unverified`. Left alone, Better Auth creates the account unverified and mails it a
  verification link — and the row by itself would then keep the real owner from signing up.
- **Linking keeps Better Auth's defaults**, and that is a decision rather than an omission: no
  `trustedProviders`, `requireLocalEmailVerified` left on, no `allowDifferentEmails`. Passwords here
  need no verified address, so anybody can register somebody else's; linking Google onto that row
  would give the squatter's password and the real owner's Google one account. Better Auth refuses
  before the validator runs, as `account_not_linked`, when either side has not verified the address.
  **What `/login` then tells the person is part of the same rule.** Its first sentence was "log in
  (reset the password if you don't know it) and verify your email; after that Google will work" —
  and following it produced the very state the defaults exist to prevent, because verifying revokes
  nothing and a reset revoked no sessions: the squatter's session (sign-up signs in) or password
  survived onto the row Google then linked. The sentence now says **reset its password first**,
  then log in and verify, and `emailAndPassword.revokeSessionsOnPasswordReset` is on, so the reset
  replaces the squatter's password *and* ends every session it opened before the row can be
  verified. That option applies to every reset, not only this one — on purpose: a reset proves the
  mailbox, and nothing an unverified password opened should outlive it. A test plays the whole
  advice through: squatter signs up, owner is refused, resets, verifies, is linked, and the
  squatter's session is gone and their password opens nothing.
- **A storefront customer is not a platform user (`link-account`, `sign-in`).** The user table holds
  shoppers too (`kind: "customer"`), and linking by email would have let one into the admin without
  anybody deciding it. A customer comes in through Google only as staff: a member of some store, or
  holding a pending invitation; anyone else is `customer_account`. **Open mode gets the same rule**:
  open means a stranger may create a *new* account, not that a shopper's existing one quietly becomes
  an admin login, and the password sign-up was never a way round it either (the address is taken).
  Membership is checked, not only invitations, because accepting spends the invitation — without it a
  customer invited as staff would be let in once and refused the day after. `kind` is never changed.
  The rule sits on `sign-in` too, so a customer whose invitation is withdrawn after Google was linked
  is refused on the next attempt rather than trusted for having once been let in.

**The host is checked in `hooks.before`**, beside the login-code rule it mirrors: `/sign-in/social`,
`/callback/*`, `/link-social`, `/get-access-token`, `/refresh-token` and `/account-info` answer 403
unless `classifyHost` says platform. It is stricter than its mirror on purpose — the code rule asks
whether a store is behind the host, this one whether the host is the platform's, so an unknown
subdomain or an unverified custom domain is refused rather than read as "not a store, so fine". (With
Google on, the last four never reach it: they are switched off on every host, below.)

**Redirects are paths, enforced at the endpoint.** Better Auth checks `callbackURL`,
`errorCallbackURL` and `newUserCallbackURL` against `trustedOrigins`, and every store subdomain is a
trusted origin (customers log in there), so an absolute URL on any store's host would have passed.
`hooks.before` now refuses anything `safeNextPath` rejects on `/sign-in/social`. **`safeNextPath`
itself had to change for that to mean anything.** It refused only a `//` or `/\` prefix, so
`/\t/evil.example` passed — and a browser drops tabs and newlines from a URL before reading it, so
that is `//evil.example`, another site. In production Better Auth's own `isSafeRelativeURL` caught it,
which left Better Auth as the only real guard; it is skipped under test (`isTest()`), so the test
meant to pin this proved nothing, and `/login`'s own `redirect(next)` never passed through it at all.
`safeNextPath` is now Better Auth's rule restated: no control character and no backslash anywhere, no
encoded `/` or `\` in the path, and `new URL(value, origin)` must stay on that origin. That tightens
`?next=` for the password login too, which is the point. The button sends `safeNextPath(next) ??
"/stores"` and `/login` (with the same `next`) for errors. `onAPIError.errorURL` is `/login` — only
while Google is on, because it also redirects `/api/auth/error` — for the failures that happen before
the sign-in's own error URL is known: a state that no longer exists, a callback replayed after it was
spent, which otherwise got Better Auth's HTML page in development and a bare `/?error=` in
production. `/login` likewise shows its sentences only while Google is on (`googleLoginNotice`).

**Less surface.** `disableIdTokenSignIn: true` shuts the endpoint's second door (a posted ID token,
verified against Google's certificates) that nothing here calls. A configured provider also brings
`/link-social`, `/get-access-token`, `/refresh-token` and `/account-info`; no page calls any of them
and they sat under the limiter's default hundred per ten seconds, so they are in `disabledPaths` while
Google is on — Better Auth's router answers 404 before any hook, limiter or write, on every host.
`prompt: "select_account"` stops a shared computer signing in whoever used Google on it last.
`/sign-in/social` already falls under Better Auth's `/sign-in` rule, the window `/sign-in/email`
spends; the callback matched no rule and had
the default hundred per ten seconds, so it now has **three per thirty seconds** of its own — stricter
on every axis, and a separate bucket because `authRateLimitKey` keys by rule, so one Google round trip
does not spend two of the password window's three.

### The pages

`/login` reads `?error=` and shows one of our own sentences for it — `signup_invite_only`,
`provider_email_unverified`, `customer_account`, `account_not_linked`, `email_not_verified`,
`access_denied` (the person cancelled at Google), one sentence for the round trip going stale
(`state_mismatch`, `state_invalid`, `state_not_found`, `state_generation_error`, `invalid_code`,
`no_code`) and a general one for anything else. The `account_not_linked` sentence sends the person
through a password reset first, for the reason under "Linking" above. The code only selects; it is never shown, and neither
is the `error_description` beside it, because a login page that repeats its query string is a
phishing page with this platform's name on it. `/signup` gets the button only while sign-ups are open;
invite-only keeps its prose. The invitation page gets it only in the no-account branch, with the
invited address as Google's `login_hint`; that was judged simple *and* correct because the page is
where Google comes back, and its Accept only ever appears for a session whose address is the
invitation's. The button (`src/components/platform/google-sign-in-button.tsx`) is original code
drawn to Google's light branding: white surface, grey hairline, the four-colour G inline, the words
"Continue with Google", a visible focus ring, a real `<button type="button">` disabled while the
redirect starts — and re-enabled on `pageshow` from the back/forward cache, or Back from Google's
page would leave it dead.

### How it was tested

`tests/integration/google-sign-in.test.ts` (twenty-two cases) drives the real flow through
`auth.handler`: `/sign-in/social` mints the state row and its signed cookie, the test plays Google,
and `/callback/google` comes back with both. The one thing stubbed is Google's token endpoint — the
only network call on this path — and every other fetch throws; the provider reads the person from the
returned `id_token` with `decodeJwt`, checking no signature, so an unsigned token is faithful. The
stub refuses what Google refuses: a code it did not issue, a `code_verifier` that does not hash to the
challenge in the authorize URL, a `redirect_uri` other than the registered one, a missing client
secret. Every case asserts the database as well as the response — a refused start counts the state
rows carrying a marker it wrote into its redirect fields, and the store-host case finishes a real
round trip on the store's host and finds nobody created — no case sends an email it does not account
for (checked after each), and the file takes back every row it made. `tests/unit/google-sign-in.test.ts`
(thirteen) pins the env decision, the boot warning, the sentences, the `/login` notice and the two
documents; `tests/unit/safe-next.test.ts` (five) pins the redirect rule. The builder watched them
fail twice before passing: first with nothing built (the flow 404ed on a missing provider), then with
the provider alone and no rules — where the nine rule cases failed on exactly what each rule stops:
an uninvited address reached `/stores`, the underscore and Google-unverified addresses got accounts,
customers got sessions in both modes and after a withdrawn invitation, a store host answered 200, an
absolute store URL was accepted as `callbackURL`, and a fourth callback in thirty seconds was not
limited. A review then found four gaps, and each new case was watched failing on the code as it was
before its fix: `/\t/evil.example` was accepted as `callbackURL` (200) and kept by `safeNextPath`;
after the squatter's password was reset their session was still there (1, not 0); `/link-social`
answered 200 to a Google-signed-in session; with Google unset, `/api/auth/error` redirected to
`/login?error=state_not_found` and `/login` would have shown a Google sentence for it; and with the
old permissive stub, a swapped `code_verifier` signed the person in and landed on `/stores`.

### The gate

Run by the lead on the finished tree: `tsc --noEmit` and `eslint` clean, vitest **96 files / 2178
tests**, `pnpm build` passes, no schema change. On the dev server, in both states. With the two
variables unset, `/login` is what it was — no button, and no notice even for `?error=signup_disabled`.
With placeholder values (a launch entry made for the check and removed after it), `/login` and
`/signup` draw the button; `POST /api/auth/sign-in/social` names `accounts.google.com` with
`redirect_uri=http://localhost:3210/api/auth/callback/google`, `prompt=select_account`, PKCE `S256`
and no secret in the URL; an absolute `callbackURL` and a store host each answer 403, `/link-social`
404; and `?error=<script>…` puts no markup of its own on the page.

**The full browser suite did not finish, and this appendix does not say it did.** 47 of 87 tests
passed; the dev server was then stopped from the app, mid-run, and was not restarted. The other 40
either failed on a refused connection or never ran, so they say nothing about this change either
way. Among them are the ones closest to it — `platform-password-reset.spec.ts` (every reset now ends
every session), `phase0-platform.spec.ts` and `verify-email.spec.ts` (sign-up and login) — so the
suite is owed one complete run before this is deployed.

### Known gaps, said out loud

- **Nothing here has met the real Google.** The flow is proven against a stub of Google's token
  endpoint; the consent screen, a real client and the registered redirect URI are unexercised, and
  there is no Playwright spec for the round trip, because a browser run needs a Google account the
  suite does not have. What the lead did run is under "The gate" below.
- **A customer can already get a platform password.** `/request-password-reset` is not host-gated,
  and `/reset-password` creates a credential account when there is none
  (`node_modules/better-auth/dist/api/routes/password.mjs`), so a shopper who controls their mailbox
  can set a password through `/forgot-password` on the platform host and sign in. "No customer has
  ever held a platform session" was true of Google's absence, not of the platform. Google does not
  widen it — it holds a customer to membership or an invitation — and closing the reset path is its
  own change, with its own decision about invited customers who reach the admin that way today.
- **A squatter can still ride along if the owner verifies before resetting.** The advice on `/login`
  is safe in its order; the other order is not. The squatter's sign-up mails the real owner a
  "Welcome! Confirm your email" link, which looks natural next to a real invitation (in invite mode
  `/sign-up/email` asks only whether the address was invited, not who is asking). If the owner clicks
  it, the row is verified, Google links on their next attempt with no error at all, and they never
  need the password — so the squatter's password keeps working. This is the unverified password
  sign-up's own weakness (verifying proves the mailbox, not who chose the password, and a verified
  owner could already live on that row by session alone); Google makes it durable. Closing it means
  changing sign-up itself — refusing an implicit link onto any row with a password would also stop
  every existing merchant from ever using Google, which is half of what was asked for — so it is left for the owner to
  decide: for example, make the password step part of verification, or refuse to link a row whose
  password was set before its address was verified (which needs a column this change did not add).
- **A revoked session can outlive its row by up to five minutes**: `session.cookieCache` answers from
  the signed cookie for that long before it looks at the database, so the reset above shuts a
  squatter out within five minutes rather than at once.
- **`account_not_linked` is one sentence for two causes** — the account's own address unverified, or
  Google's — because Better Auth returns the same code for both before any hook runs. For the second
  (rare: Google accounts on a non-Google address that was never confirmed) the reset-first advice is
  harmless but does not help; the person keeps their password login.
- **Google's tokens are stored as Better Auth writes them**, unencrypted in `account`, and nothing
  reads them; `account.encryptOAuthTokens` is the switch if that ever matters. (Nothing can hand them
  out either: `/get-access-token` and `/account-info` are switched off.)
- **There is no way to connect Google from inside the admin.** `/link-social` is switched off, so a
  merchant links Google by signing in with it once, which needs both addresses verified and equal.
- **The round trip is tied to the host the button was pressed on**: the state cookie lives there,
  and Google always comes back to `BETTER_AUTH_URL`. A `www.` that does not redirect ends on `/login`
  with the stale-round-trip sentence (docs/DEPLOY.md §10 says so).
- **In open mode the invitation page's button can make a stray account** if the person picks a
  different Google account; the page then offers "Log out and continue". Invite mode refuses it.
- **The callback's rate window is per address**: three round trips in thirty seconds for everybody
  behind one NAT.
