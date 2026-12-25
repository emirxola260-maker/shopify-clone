# Shopcraft

A self-hostable, multi-store commerce platform in modern TypeScript: one login, many stores, each
with its own admin and its own storefront.

![A store's storefront, showing featured products](docs/images/storefront.png)

| Admin | Theme editor |
|---|---|
| ![The product list in the admin](docs/images/admin-products.png) | ![The theme editor with a live preview](docs/images/theme-editor.png) |

> **Status: early.** Shopcraft runs locally and has a large automated test suite, but it has not been
> deployed to production, and card payments have only been tested against a stand-in for Stripe.
> Known gaps are listed openly in `docs/PLAN.md`; read them before you put a real store on it.

## What it does

- **Catalog:** products with variants, manual and automated collections, inventory across locations, transfers, reviews, gift cards
- **Selling:** cart, checkout, discounts, shipping zones and rates, taxes, markets with their own price adjustments, draft orders
- **After the sale:** fulfillment, refunds, returns, order editing, abandoned-checkout recovery
- **Storefront:** section-based theme editor, pages, blogs, menus, customer accounts, custom domains
- **Running it:** staff roles and permissions, analytics, email campaigns, customizable notifications, custom data
- **Building on it:** Admin and Storefront HTTP APIs, and signed webhooks

Not built: Stripe subscriptions, carrier-calculated rates and labels, and charging in more than one currency.

## Built with

- **App:** Next.js 16 (App Router, Cache Components), React 19, TypeScript, Tailwind v4, shadcn/ui
- **Data:** Postgres, Prisma 7, S3-compatible or local file storage
- **Auth:** Better Auth (a store is an organization; staff roles; email codes for shoppers; optional Google sign-in)
- **Payments:** Stripe Payment Intents, and manual methods such as cash on delivery

## Getting started

You need Node 24, pnpm, and Docker (for the local Supabase Postgres).

```bash
git clone https://github.com/emirxola260-maker/shopify-clone.git
cd shopify-clone
pnpm install
npx supabase start            # Postgres on :54322
cp .env.example .env.local    # works as it is for local development
pnpm db:deploy                # create the tables
pnpm db:seed                  # demo account and demo store
pnpm dev                      # http://localhost:3210
```

Any Postgres works in place of Supabase: point `DATABASE_URL` and `DIRECT_URL` in `.env.local` at it.
Without Stripe keys, checkout offers manual payment methods only.

| What | URL |
|---|---|
| Platform (login, store picker, admin) | http://localhost:3210 |
| Storefront of store `demo` | http://demo.localhost:3210 (or http://localhost:3210/s/demo) |
| Outgoing email, dev inbox | http://localhost:3210/dev/mail |
| Mailpit inbox (with `EMAIL_TRANSPORT=smtp`, see below) | http://127.0.0.1:54324 |
| Supabase Studio | http://127.0.0.1:54323 |

`.env.example` ships `EMAIL_TRANSPORT=file`, so mail is written to disk and read at `/dev/mail`
without the Supabase stack running. Watching mail arrive in Mailpit instead takes two steps, and the
first one is easy to miss: **uncomment `smtp_port = 54325` under `[local_smtp]` in
`supabase/config.toml` and restart the stack** (`npx supabase stop && npx supabase start`) — as
shipped, that section publishes only the web UI on 54324, so port 54325 is bound by nothing and an
`EMAIL_TRANSPORT=smtp` send fails with a connection refusal rather than landing in the inbox. Then
set `EMAIL_TRANSPORT=smtp` in `.env.local` and restart the dev server.

Seed login: `owner@example.com` / `password123`. `pnpm db:seed` refuses to run against anything but
a database on this machine; `.env.example` says how to override that, and why you should not.

## Scripts

`pnpm dev` · `pnpm build` · `pnpm typecheck` · `pnpm test` (Vitest) · `pnpm test:e2e` (Playwright) · `pnpm db:migrate` · `pnpm db:seed` · `pnpm db:reset` · `pnpm db:studio`

## Running the end-to-end suite

`pnpm test:e2e` runs four Playwright projects in order, each depending on the one before it:

| Project | Matches | Why it is separate |
|---|---|---|
| `chrome` | everything else | the buying suites, in parallel |
| `chrome-settings` | `settings-*.spec.ts` | settings writes that would change what a buying suite sees |
| `chrome-exclusive` | `exclusive-*.spec.ts` | serial: settings that stop other suites while they are on |
| `chrome-alone` | `alone-*.spec.ts` | serial and last: specs that write files under `src/` while they run, which makes the dev server full-reload every open page |

One spec at a time is `pnpm exec playwright test tests/e2e/<file> --project=<project> --no-deps`.

Two things this suite has learned the hard way on a 16 GB machine:

- **Restart the dev server before a full run.** It grows to several GB over a working session, and
  once the machine starts swapping the tests fail on timeouts that have nothing to do with the app.
- **Stop the dev server and delete `.next/dev/cache` between long runs** — it reached 11 GB in one
  afternoon, 4.7 GB of it from a single full run, and a full disk makes every command fail. Do
  **not** disable Turbopack's persistent dev cache to avoid that: with it off the dev server exits
  cleanly, with no error, about five minutes into the suite, every time. `next.config.ts` carries
  the same warning next to the flag.

## Structure

```
src/proxy.ts                  host → /sf/{mode}/{key} rewrite (sub | domain | path)
src/app/(platform)            login, signup, /stores, /store/{handle}/… (admin)
src/app/(storefront)/sf       storefront, under [mode]/[key]
src/app/(preview)             theme editor preview frame
src/app/api                   auth, upload, files, events, health, stripe + email webhooks, cron, admin/storefront API
src/server                    db, auth, session/permissions, email, storage, maintenance, modules/<domain>
src/components/{ui,admin,platform}, src/storefront
prisma/                       schema + migrations + seed
scripts/rewrite-media-urls.ts repair stored file URLs after a STORAGE_DRIVER change
supabase/config.toml          local stack (auth disabled; media bucket declared)
```

Design reference (data model, state machines, phases): see the plan in `docs/PLAN.md`. Going live on Vercel + Supabase: `docs/DEPLOY.md`.

## Contributing

Bug reports, questions and pull requests are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The bundled agent skills in `.agents/skills` are Prisma's, under their own MIT license.

Shopcraft is an independent project. It is not affiliated with or endorsed by Shopify, whose name is
a trademark of Shopify Inc., and it contains none of their code.
