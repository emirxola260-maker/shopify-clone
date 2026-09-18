# Shopcraft (multi-store, personal use)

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
pnpm dev                           # port 3210
```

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
