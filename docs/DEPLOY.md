# Deploying Shopcraft

Vercel runs the app, Supabase holds Postgres and the media bucket, Resend sends email, Stripe takes cards. Every variable below is one the code reads; `.env.example` documents the same names with their local values.

## 1. Supabase project

1. Create a project. From **Project Settings › Database** copy:
   - the pooled connection string (port 6543, `POSTGRES_PRISMA_URL` in Supabase's Vercel integration) → `DATABASE_URL`
   - the direct connection string (port 5432, `POSTGRES_URL_NON_POOLING`) → `DIRECT_URL`
2. Apply the schema from your machine against the **direct** URL. The migrations are hand-checked and carry partial unique indexes and CHECK constraints Prisma cannot express, so they must run in order, through Prisma:
   ```bash
   DATABASE_URL="<direct url>" DIRECT_URL="<direct url>" pnpm db:deploy
   ```
3. **Do not run `pnpm db:seed` against production.** It creates the demo store and the fixture login `owner@example.com / password123`. Your own account comes from `/signup` (section 4).
4. Storage: create a **public** bucket named `media` (or set `S3_BUCKET` to whatever you name it). Under **Project Settings › Storage › S3 connection** create an access key and note the endpoint (`https://<ref>.supabase.co/storage/v1/s3`), the region, the key id and the secret. The public base URL of the bucket is `https://<ref>.supabase.co/storage/v1/object/public/media`.

## 2. DNS

The platform answers on `ROOT_DOMAIN`; every store answers on `{handle}.ROOT_DOMAIN`, and merchants who connect their own domain are told to CNAME it to `cname.ROOT_DOMAIN`. One wildcard covers all of that:

| Record | Name | Value |
| --- | --- | --- |
| A | `@` | `76.76.21.21` |
| CNAME | `*` | `cname.vercel-dns.com` |

Add both `yourdomain.com` and `*.yourdomain.com` to the Vercel project under **Settings › Domains**.

A merchant's own domain is verified by a TXT record at `_shopcraft-challenge.<their domain>` and pointed at the platform with an A record (`76.76.21.21`, or `PLATFORM_IP` if you set it) for an apex domain, or a CNAME to `cname.ROOT_DOMAIN` for a subdomain. With `VERCEL_PROJECT_ID` and `VERCEL_API_TOKEN` set (section 3) the app adds the domain to this Vercel project itself and Vercel issues the certificate; without them the app checks DNS directly and you add the domain to the project by hand.

## 3. Vercel project

Import the repository. Framework Next.js, build `pnpm build`, install `pnpm install` (its `postinstall` runs `prisma generate`). Keep Vercel's default Node.js version.

`vercel.json` schedules `/api/cron/jobs` every ten minutes. A Hobby plan accepts only daily crons: change the schedule there to `0 5 * * *`, and know that queued work (emails, webhook deliveries, campaign batches, scheduled campaigns) then waits until the next request kicks the queue, which every admin write does.

### Environment variables (Production)

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | pooled Supabase URL |
| `DIRECT_URL` | direct Supabase URL |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | `https://yourdomain.com` |
| `PLATFORM_SIGNUP_MODE` | `open` until your account exists, then `invite` (anything but `open` closes signup) |
| `ROOT_DOMAIN`, `NEXT_PUBLIC_ROOT_DOMAIN` | `yourdomain.com`, no scheme, no port |
| `NEXT_PUBLIC_PLATFORM_NAME` | `Shopcraft`, or your own name |
| `STORAGE_DRIVER` | `s3` (already the production default; only `local` turns it off) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_PUBLIC_URL` | from step 1.4 |
| `EMAIL_TRANSPORT` | `resend` (a set `RESEND_API_KEY` selects it too; with neither, production tries SMTP on localhost and every email fails) |
| `RESEND_API_KEY` | from Resend, after verifying your sending domain there |
| `EMAIL_FROM` | `Shopcraft <no-reply@yourdomain.com>`, an address on that verified domain |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe test keys first, live keys when ready; leave both empty to sell with manual payment methods only |
| `STRIPE_WEBHOOK_SECRET` | the signing secret of the endpoint in section 5 |
| `CRON_SECRET` | `openssl rand -hex 32`; Vercel sends it as the cron's bearer token |
| `WEBHOOK_SECRET` | `openssl rand -hex 32`; pin it, it seals every merchant's endpoint secret |
| `CAMPAIGN_SECRET` | `openssl rand -hex 32`; pin it, it signs every unsubscribe link ever sent |
| `VERCEL_PROJECT_ID`, `VERCEL_API_TOKEN`, `VERCEL_TEAM_ID` (team accounts only) | optional; lets Settings › Domains add merchants' domains to this project (section 2) |
| `PLATFORM_IP` | optional; the A record merchants are shown, default `76.76.21.21` |

Leave `WEBHOOK_ALLOW_HTTP`, `WEBHOOK_ALLOW_PRIVATE_HOSTS` and `TRUSTED_PROXY_HEADERS` unset: the first two are ignored in production, and Vercel sets the third itself.

Deploy. Session cookies are secure-only in production, so the platform must be reached over https from the first request.

## 4. First run

1. Open `https://yourdomain.com/signup`, create your account and your first store. Then set `PLATFORM_SIGNUP_MODE=invite` and redeploy, so nobody else can.
2. The store answers at `https://{handle}.yourdomain.com` at once. Settings › Domains connects a domain you own.
3. Settings › Payments: add a manual payment method, or enable Stripe once section 5 is done.

## 5. Stripe

1. In the Stripe dashboard add a webhook endpoint at `https://yourdomain.com/api/stripe/webhook` sending these events, which are the ones the checkout handles:
   - `payment_intent.succeeded`
   - `payment_intent.amount_capturable_updated`
   - `payment_intent.payment_failed`
   - `payment_intent.canceled`
   - `charge.refunded`
2. Copy the endpoint's signing secret to `STRIPE_WEBHOOK_SECRET` and redeploy.
3. Pay at a store's checkout with a Stripe test card; the order page shows the payment as a transaction.

## 6. Checks after deploying

- A GET of `https://yourdomain.com/api/cron/jobs` with `Authorization: Bearer $CRON_SECRET` answers JSON with `processed`, `failed`, `maintenance`, `webhooks`, `campaignsStarted` and `rateWindowsSwept`. That is exactly what the cron calls.
- Settings › Notifications › any email › **Send test email** lands in your inbox through Resend.
- Products › Add product with an image: the image URL starts with `S3_PUBLIC_URL`.
- A store on a connected merchant domain loads over https; Vercel issues the certificate once the domain resolves.

## What is not built

Stripe subscriptions (deferred until Stripe test keys exist), carrier rates and labels, charging in more than one currency (markets adjust displayed prices only), and everything Appendix I of `docs/PLAN.md` lists as left out on purpose.
