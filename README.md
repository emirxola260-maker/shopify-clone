# Shopify clone (multi-store, personal use)

A personal Shopify-style platform: one login, many stores, each with its own admin and storefront.

- **App:** Next.js 16 (App Router, `proxy.ts`, Cache Components), React 19, TypeScript
- **Data:** Postgres on Supabase, Prisma 7 (pinned 7.10), Supabase Storage (S3 protocol)
- **Auth:** Better Auth (organization = store, staff roles, email OTP for customers)
- **UI:** Tailwind v4 + shadcn/ui, Polaris-style admin, Dawn-style storefront
- **Payments:** Stripe Payment Intents + manual payment methods (Phase 2)

## Local development

Requirements: Node 24, pnpm, Docker Desktop.

```bash
pnpm install
npx supabase start                 # Postgres :54322, API :54321, Studio :54323, Mailpit :54324
cp .env.example .env.local         # then fill S3 keys from `npx supabase status -o json`
pnpm db:migrate                    # apply migrations to the local database
pnpm db:seed                       # demo user + demo store
pnpm dev
```

| What | URL |
|---|---|
| Platform (login, store picker, admin) | http://localhost:3000 |
| Storefront of store `demo` | http://demo.localhost:3000 (or http://localhost:3000/s/demo) |
| Mailpit inbox (all outgoing email) | http://127.0.0.1:54324 |
| Supabase Studio | http://127.0.0.1:54323 |

Seed login: `owner@example.com` / `password123`.

## Scripts

`pnpm dev` · `pnpm build` · `pnpm typecheck` · `pnpm test` (Vitest) · `pnpm test:e2e` (Playwright) · `pnpm db:migrate` · `pnpm db:seed` · `pnpm db:reset` · `pnpm db:studio`

## Structure

```
src/proxy.ts                  host → /s/{handle} rewrite
src/app/(platform)            login, signup, /stores, /store/{handle}/… (admin)
src/app/(storefront)/s/[store] storefront
src/app/api                   auth, upload, stripe webhook, cron
src/server                    db, auth, session/permissions, email, storage, modules/<domain>
src/components/{ui,admin,storefront}
prisma/                       schema + migrations + seed
supabase/config.toml          local stack (auth disabled; media bucket declared)
```

Design reference (data model, state machines, phases): see the plan in `docs/PLAN.md`. Going live on Vercel + Supabase: `docs/DEPLOY.md`.
