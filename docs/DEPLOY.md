# Deploying Shopcraft

Vercel runs the app, Supabase holds Postgres and the media bucket, Resend sends email, Stripe takes cards. Every variable below is one the code reads; `.env.example` documents the same names with their local values, and `tests/unit/docs.test.ts` fails when a file under `src/` reads a literal `process.env.NAME` that `.env.example` does not declare. It has two blind spots worth knowing: a dynamic read (`process.env[name]`) is invisible to it, as is anything outside `src/` — so `prisma/`, `scripts/` and the config files are on the honour system, and a variable that lives only in the table below (the `VERCEL_*` ones, `PLATFORM_IP`) is excused by name in that test's allowlist rather than caught by it.

## 1. Supabase project

1. Create a project. From **Project Settings › Database** copy:
   - the pooled connection string (port 6543, `POSTGRES_PRISMA_URL` in Supabase's Vercel integration) → `DATABASE_URL`
   - the direct connection string (port 5432, `POSTGRES_URL_NON_POOLING`) → `DIRECT_URL`
2. Apply the schema from your machine against the **direct** URL. The migrations are hand-checked and carry partial unique indexes and CHECK constraints Prisma cannot express, so they must run in order, through Prisma:
   ```bash
   DATABASE_URL="<direct url>" DIRECT_URL="<direct url>" pnpm db:deploy
   ```
3. **Do not run `pnpm db:seed` against production.** It creates the demo store and the fixture login `owner@example.com / password123`. It now refuses on its own — the seed checks `NODE_ENV` and the host of `DIRECT_URL` (else `DATABASE_URL`) and stops unless that host is on this machine — but the refusal is a seatbelt, not permission to try. Your own account comes from `/signup` (section 4).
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

`vercel.json` schedules `/api/cron/jobs` every ten minutes, and that route declares `maxDuration = 60` — the Hobby ceiling. It spends one wall clock across the housekeeping passes and the queue drain, so a slow pass costs the drain rather than pushing the function past its limit and being killed with jobs still claimed; a paid plan allows 300, and raising `maxDuration` is the one-line change if a backlog stops fitting.

**On a Hobby plan only daily crons are accepted**: change the schedule to `0 5 * * *` and know exactly what that costs, because the common summary of it is wrong. The **job queue** is fine — `kickJobs()` drains it after every admin write and after every order, so emails, webhook deliveries and campaign batches still move within seconds. What only the cron route calls is the housekeeping: **due scheduled campaigns** (`campaignsStarted`), **webhook maintenance**, **Stripe event reprocessing** (`stripeEvents`), **rate-window sweeping** and the **retention sweeps**. So on a daily cron a campaign scheduled for 10am goes out at the next 05:00, and the data-lifetime sweeps in section 8 run once a day. Checkout reservation release is the exception in the other direction: it also runs opportunistically on storefront checkout traffic, throttled per instance.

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
| `EMAIL_FROM_MARKETING` | optional; the `From:` for campaigns only, on the same verified domain. Unset, campaigns send from `EMAIL_FROM` and spend the reputation order confirmations depend on |
| `RESEND_WEBHOOK_SECRET` | the signing secret of the endpoint in section 6 |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe test keys first, live keys when ready; leave both empty to sell with manual payment methods only |
| `STRIPE_WEBHOOK_SECRET` | the signing secret of the endpoint in section 5 |
| `CRON_SECRET` | `openssl rand -hex 32`; Vercel sends it as the cron's bearer token, and `/api/health` reads it for queue depth |
| `WEBHOOK_SECRET` | `openssl rand -hex 32`; pin it, it seals every merchant's endpoint secret |
| `CAMPAIGN_SECRET` | `openssl rand -hex 32`; pin it, it signs every unsubscribe link ever sent |
| `GIFT_CARD_SECRET` | `openssl rand -hex 32`; pin it, it keys the stored copy of every gift card code |
| `VERCEL_PROJECT_ID`, `VERCEL_API_TOKEN`, `VERCEL_TEAM_ID` (team accounts only) | optional; lets Settings › Domains add merchants' domains to this project (section 2) |
| `PLATFORM_IP` | optional; the A record merchants are shown, default `76.76.21.21` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional; both, or neither. Sign in with Google on the platform's login (section 10) |

Leave `WEBHOOK_ALLOW_HTTP`, `WEBHOOK_ALLOW_PRIVATE_HOSTS`, `AUTH_RATE_LIMIT` and `ALLOW_PRODUCTION_SEED` unset: the first two are ignored in production, the third is already on there, and the fourth exists only to defeat a safety check.

`TRUSTED_PROXY_HEADERS` is the one to think about rather than skip. On Vercel it is unnecessary — the app detects Vercel itself and trusts `x-real-ip`. **Anywhere else behind a proxy you must set it to `1`**, or every anonymous caller hashes to one shared `unknown` bucket and spends a single rate window between them. Six surfaces key on it, and two of them make the shared bucket visible to real visitors: storefront **review submission** and **campaign unsubscribe** (both the guess limit and the confirmation limit), then campaign **test sends**, the **verify-email resend**, the storefront **analytics beacon** and the API's **failed-authentication counter**. Set it only when something in front of the app really does overwrite `x-real-ip` / `X-Forwarded-For` with the connecting address; with nothing in front, those headers are the client's own text and trusting them hands an attacker a fresh window per request.

### What refuses to start, and what only warns

`src/instrumentation.ts` runs `checkEnv()` once per server instance. Under `NODE_ENV=production` four missing values are **fatal and the server refuses to start**: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and `ROOT_DOMAIN`. A missing `ROOT_DOMAIN` is why that list exists — before the check, it made every host look like an unknown store's custom domain, so the whole platform, `/login` included, rendered "this store is currently unavailable" with nothing in any log. The check looks at that one name: host resolution would accept `NEXT_PUBLIC_ROOT_DOMAIN` on its own, but the boot check would not, so set both as the table above says.

Everything else is a logged warning naming the value and what it costs: `CRON_SECRET` (the cron route 401s every call, so nothing above ever runs), `RESEND_WEBHOOK_SECRET` (bounce handling is off), `WEBHOOK_SECRET` / `CAMPAIGN_SECRET` / `GIFT_CARD_SECRET` (each falls back to `BETTER_AUTH_SECRET`, so rotating that secret invalidates every stored endpoint secret, every unsubscribe link already sent and every gift card code already issued), the s3 driver without `S3_BUCKET` or `S3_PUBLIC_URL`, and exactly one of `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (Sign in with Google stays off until both are set; neither is ever required).

**Timing matters here.** This Next skips the instrumentation hook during `next build` entirely, so a build reports nothing and a misconfigured deployment fails when its server boots. Watch the first boot's logs after a deploy that changed variables. One failure arrives even earlier: `next.config.ts` reads `S3_PUBLIC_URL` as it loads, so a value that is not an absolute URL (a missing `https://` is the typo this variable invites) fails the build with `S3_PUBLIC_URL is not a valid absolute URL: <value>`.

Deploy. Session cookies are secure-only in production, so the platform must be reached over https from the first request.

## 4. First run

1. Open `https://yourdomain.com/signup`, create your account and your first store. Then set `PLATFORM_SIGNUP_MODE=invite` and redeploy, so nobody else can. Invite mode is enforced by the endpoint, not only by the page: `POST /api/auth/sign-up/email` answers 403 unless a pending, unexpired invitation exists for that address, so it cannot be walked around with curl. Staff you invite sign up through that same endpoint, and their invitation is what lets them through.
2. The store answers at `https://{handle}.yourdomain.com` at once. Settings › Domains connects a domain you own.
3. Settings › Payments: add a manual payment method, or enable Stripe once section 5 is done.

## 5. Stripe

1. In the Stripe dashboard add a webhook endpoint at `https://yourdomain.com/api/stripe/webhook` sending these thirteen events, which are exactly the ones the handler switches on:
   - `payment_intent.succeeded`
   - `payment_intent.amount_capturable_updated`
   - `payment_intent.payment_failed`
   - `payment_intent.canceled`
   - `charge.refunded`
   - `refund.created`
   - `refund.updated`
   - `refund.failed`
   - `charge.dispute.created`
   - `charge.dispute.updated`
   - `charge.dispute.closed`
   - `charge.dispute.funds_withdrawn`
   - `charge.dispute.funds_reinstated`
2. Copy the endpoint's signing secret to `STRIPE_WEBHOOK_SECRET` and redeploy.
3. Pay at a store's checkout with a Stripe test card; the order page shows the payment as a transaction.

The list grew twice, and both additions matter to a deployment that already exists. The three `refund.*` events have been handled since Phase 4 but were never in this list, so an endpoint configured from an older copy of this file never received them (`charge.refunded` covered most of the same ground, which is why nobody noticed). The five `charge.dispute.*` events are new: without them a chargeback is invisible and the admin keeps showing the order as paid after the money has been pulled back. `payment_intent.payment_failed` now also raises the staff "payment failed" alert email, so a store that turned that notification on needs the subscription for it to arrive.

An event the app fails to process is retried on its own: failed and abandoned rows are re-armed by the `stripeEvents` maintenance pass for 30 days, up to six dispatches over an event's whole life, and one that can no longer be retried writes a `stripe_event_failed` entry in the store's activity log naming the event, its type and the last error. That is the only surface those rows have — nothing else reports them.

## 6. Resend, and bounced addresses

1. In Resend, verify the sending domain and create the API key (`RESEND_API_KEY`).
2. Add a webhook endpoint at `https://yourdomain.com/api/email/webhook`, subscribed to exactly two event types:
   - `email.bounced`
   - `email.complained`
3. Copy the endpoint's signing secret — Svix form, `whsec_` followed by base64 — to `RESEND_WEBHOOK_SECRET` and redeploy.

Every other Resend event (`email.sent`, `delivered`, `opened`, `clicked`, `delivery_delayed`, `failed`, `suppressed`, `contact.*`, `domain.*`, `suppression.*`) is answered `200` and ignored, so subscribing to more only buys traffic.

The secret is the only authentication on a public POST route, so with it unset or blank the endpoint refuses every request with a bare `401`: bounce handling is simply off until it is set, and the endpoint is never open. Verification is an HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${raw body}`, compared in constant time against every `v1` entry of the `svix-signature` header (the `webhook-*` spelling is accepted too); a timestamp more than five minutes from now in either direction is refused as a replay. No `svix` or `standardwebhooks` dependency was added — `node:crypto` does it. The answers are `401` for any signature, secret or timestamp failure, `400` for a body that passed the signature but is not JSON, `200 {received, ignored}` for an event type the app does not act on or a message id this platform never sent, `200 {received, channel, suppressed}` on success, and `500` so the provider redelivers if applying it throws. Applying the same event twice changes nothing.

**What suppresses an address:** only a bounce whose `data.bounce.type` is `Permanent`, and any complaint. Transient bounces (a full mailbox, greylisting, an autoresponder) and Undetermined ones mark the delivery row `BOUNCED` and suppress nobody, so a full inbox never costs a store a customer. The store comes from the delivery row the provider's message id names, never from the payload, so a suppression is per store and one merchant's bounce never silences another merchant's mail to the same person. One consequence of section 8: once a `NotificationDelivery` row has been swept, a late bounce naming it is ignored, which is intended.

A suppressed address stops everything except two things, both deliberate. The **customer login code** is still sent, so a spam complaint cannot lock somebody out of their own account. And a **complaint alone** does not stop the gift card email, the refund notice or the draft order invoice — `COMPLAINED` means a working mailbox pressed "spam", almost always on a campaign, and those three are the only mail carrying something the customer has already paid for. A permanent bounce stops them too, and so does a staff member's manual entry. Everything else — order confirmations, shipping, cancellations, welcome, staff alerts and every campaign — is stopped by any entry.

Merchants manage the list in two places: a suppressed customer's **Customers › the customer › Marketing** card, and **Settings › Notifications › "Addresses this store has stopped emailing"**, which is the one that matters for a deployment, because the address most likely to bounce in a working store is the one the store's own staff alerts go to — and it belongs to no customer, so it appears on no customer's page. Both offer "Allow email again".

## 7. Storage, and changing `STORAGE_DRIVER` afterwards

`S3_PUBLIC_URL` does more than one job now. It is the base every uploaded file's URL is built from, it is the **only remote host `next/image` will optimize in a deployment** (a wildcard would let anyone turn this deployment into a free image CDN for any Supabase project on the internet; `next.config.ts` also keeps two unconditional `http://127.0.0.1:54321` / `http://localhost:54321` patterns for the local Supabase stack, which are unreachable from a deployed server and cost nothing there), and its origin is the one non-`self` `img-src` in the report-only CSP. It is read when the config module loads, so changing it needs a redeploy; unset in production, remote images 400 rather than being optimized.

A file's public URL is computed once, at upload, and frozen into the database. So **flipping `STORAGE_DRIVER` (or moving buckets, or changing `S3_PUBLIC_URL`) breaks every image already uploaded** until the stored strings are repaired. Immediately after the flip, from a machine holding `DATABASE_URL` and the new storage variables in its environment:

```bash
pnpm exec tsx scripts/rewrite-media-urls.ts            # dry run: prints, writes nothing
pnpm exec tsx scripts/rewrite-media-urls.ts --apply    # then write
```

Options: `--store=<storeId>` for one store, `--batch=<n>` rows per transaction (default 200, capped at 1000 — a larger number is clamped, not refused), `--examples=<n>` before/after lines (default 6), `--to-local` to allow an apply that resolves to the local driver. It needs no dev server and no running app, and introduces no environment variable of its own. Every flag is otherwise strict — `--store=` with no value, a value on `--apply`, a non-numeric `--batch`, an unknown option or a repeated one are all errors rather than silent defaults. Running it twice is safe and expected: the second `--apply` reports 0 changes and writes nothing, so "run it again if you are not sure" is honest advice.

**The script moves no bytes**, and this is the step that is easy to miss. It rewrites strings only. Before or immediately after `--apply`, upload every object under `.data/uploads` to the bucket keeping the `stores/<storeId>/<file>` key layout exactly — the dry run prints the keys it will write, so it doubles as the list of objects that must exist. Skip it and a 404 at `/api/files/<key>` simply becomes a 404 at `<S3_PUBLIC_URL>/<key>` while the repair reports success. The same holds for a bucket-to-bucket move: copy the objects across, then run this.

What it repairs: `MediaFile.url` (recomputed from `storageKey`), `LineItem.imageUrl` (the thumbnail an order line froze at checkout) and the theme documents (`Theme.settingsData`/`draftSettings`, `ThemeTemplate.sectionsJson`/`draftJson`, `ThemeSectionGroup.json`/`draftJson` — where the logo, the favicon and section images are stored as bare URL strings). Anything that points at a file by id — collection images, article featured images, the store's social image, `file_reference` metafields — reads `MediaFile.url` through the relation and needs nothing.

What it deliberately does not touch, and you must fix by hand: a storage URL typed or pasted into merchant-authored HTML (a page, an article, a policy, a campaign body, a product description) or into a hand-typed link (a menu item, a `url`-type metafield, a tracking URL). The admin's rich-text editor cannot insert an image, so these exist only if someone posted HTML through the Admin API; search those bodies for the old prefix after the flip. Email already delivered keeps the dead URL for good — its body is rendered at send time and never stored.

Two refusals to know about before a 2am run. With `STORAGE_DRIVER=s3` and no `S3_PUBLIC_URL` it refuses to run at all rather than rewriting every URL to a bare path. And with the driver resolving to `local` it refuses `--apply` unless `--to-local` is passed: the CLI loads this repo's `.env.local`, which pins `STORAGE_DRIVER=local`, and dotenv never overrides an exported variable — so an operator who exported only `DATABASE_URL` would otherwise rewrite a production database's URLs back to `/api/files/...` in one command. **Export the storage variables of the deployment you are repairing.**

Two counts in the closing line mean "this wants a human". A `MediaFile` row whose URL does not name its own `storageKey` (an import, a hand-edit, an external CDN) is left alone and reported as such. Separately, a derived value — an order line's thumbnail, a theme image setting — that still looks like one of this platform's objects but sits under a base this run could not learn is counted as skipped; the bases are learned from `MediaFile` rows that still exist, so a thumbnail whose media file was deleted before an earlier bucket move cannot be repaired automatically. If either count is not zero, those rows need looking at.

Finally, the script purges no cache. On Vercel, changing `STORAGE_DRIVER` triggers a redeploy, which is what makes the new URLs visible; if the variable is changed without one, redeploy after running the script.

## 8. What the database throws away, and when

The retention sweep runs as the last maintenance pass of the cron route, with its own wall-clock budget, so whatever it does not reach is taken by the next run. The thresholds are named constants in `src/server/modules/maintenance/retention.ts`; these are their values:

| Rows | Kept for | Notes |
| --- | --- | --- |
| `StorefrontEvent` | 400 days | the analytics beacon. Every dashboard preset's own window is inside this; only *last 12 months compared with the previous 12* reaches past it, so the earlier period can show short |
| `Job`, `SUCCEEDED` | 7 days | |
| `Job`, `FAILED` | 90 days | `PENDING` and `RUNNING` jobs are never touched at any age |
| `NotificationDelivery` | 90 days | after this, a late bounce naming that delivery is ignored (section 6) |
| `StripeWebhookEvent`, `PROCESSED` | 30 days | `RECEIVED`, `FAILED` and `IGNORED` are kept; the floor stays far above the three days Stripe retries for |
| abandoned carts (`ACTIVE`) | 60 days | and only if the recovery link is older than 30 days, no live Stripe intent is attached (90-day grace), and no gift card hold or stock reservation is live. `COMPLETED`, `MERGED` and `EXPIRED` carts are never touched |

The **Event** table — the merchant-visible activity timeline behind every order, customer and gift card history — is swept by nothing, deliberately, and a test pins that so a later pass cannot add it by analogy.

The one merchant-visible consequence is the **Abandoned checkouts** screen: it reads exactly the carts this sweep deletes and has no date filter of its own, so checkouts older than 60 days disappear from it. That is the intent — the app's own recovery link dies at 30 days, so a checkout twice past that is a row nobody will act on.

Volume caps keep a run bounded: 20,000 rows per statement, 2,000 carts per cleanup, at most one cart cleanup in flight and one every six hours. The cron's `retention` key reports what each run did, and a `skipped` list that is non-empty on every run means the cron is too short for the backlog, not that anything failed.

## 9. Checks after deploying

- **`GET https://yourdomain.com/api/health`** is the probe to point a monitor at. Unauthenticated it answers `200 {"ok":true}`, or `503 {"ok":false}` when the database cannot be reached, with `Cache-Control: no-store`. It runs one `SELECT 1` and nothing else — no maintenance pass, no job claimed, no job enqueued.
  With `Authorization: Bearer $CRON_SECRET` it adds `{ db, pendingJobs, oldestPendingAgeMs, failedJobs24h }`. `oldestPendingAgeMs` is how many milliseconds late the oldest *due* job is, and `null` when nothing is due — that is the number that says the drain has stopped, while a backlog scheduled for tomorrow is not a problem. A wrong or stale token is not an error: it falls back to the public body, so a rotated monitor secret never reads as an outage.
- **`GET https://yourdomain.com/api/cron/jobs` with `Authorization: Bearer $CRON_SECRET` drains the queue by hand.** Use it to kick things along, never as a monitor: it releases expired reservations, retries webhooks, starts due campaigns, sweeps rate windows, reprocesses Stripe events and runs the retention sweeps on every call. It answers JSON with `processed` and `failed` from the drain, then one key per maintenance pass: `maintenance` (`{ released, giftCardHoldsReleased, emails }`), `webhooks`, `campaignsStarted`, `rateWindowsSwept`, `stripeEvents` (`{ enqueued, inFlight, deadLettered }`) and `retention` (`{ storefrontEvents, jobs, notificationDeliveries, stripeWebhookEvents, cartCleanupQueued, skipped }`). A pass that throws publishes `{ error }` under its own name and costs neither the passes after it nor the drain.
- Settings › Notifications › any email › **Send test email** lands in your inbox through Resend.
- Products › Add product with an image: the image URL starts with `S3_PUBLIC_URL`.
- A store on a connected merchant domain loads over https; Vercel issues the certificate once the domain resolves.
- `https://yourdomain.com/robots.txt` and `/sitemap.xml` answer per host: the platform host disallows the admin and serves an empty sitemap, a store host names its own sitemap at its primary verified domain, and a password-protected store closes both.

## 10. Sign in with Google (optional)

The platform's login can offer **Continue with Google** to merchants and staff. A store's customers never see it: they keep their email codes, and starting or finishing a Google sign-in answers 403 on a store's subdomain or custom domain. It is off until both values below are set; with neither there is no button, the Google endpoints answer that there is no such provider, and `/login` ignores `?error=` as it always did.

1. In [Google Cloud Console](https://console.cloud.google.com/), in a project of your own, set up the **OAuth consent screen** (called **Google Auth Platform › Branding / Audience** in the newer console): app name, a support email, `yourdomain.com` as an authorised domain, audience **External**. The default scopes — `openid`, `email`, `profile` — are all this needs and are non-sensitive, so no review is involved. **Publish the app** ("In production"): while it is "Testing", only the test users listed there can sign in.
2. Create an **OAuth client ID** of type **Web application** (**APIs & Services › Credentials**, or **Google Auth Platform › Clients**). No JavaScript origins are needed. Under **Authorised redirect URIs** add, exactly:
   - `https://yourdomain.com/api/auth/callback/google` — production, which is `BETTER_AUTH_URL` followed by `/api/auth/callback/google`
   - `http://localhost:3210/api/auth/callback/google` — local development, if you want it there too

   Google compares the URI character for character. A `www.` the value does not have, `http` for `https`, or a trailing slash is a `redirect_uri_mismatch` on Google's own page, and the person never comes back.
3. Copy the client ID to `GOOGLE_CLIENT_ID` and the client secret to `GOOGLE_CLIENT_SECRET` (the Vercel project's environment variables; `.env.local` for development) and redeploy — the provider is built when the server starts. One without the other is logged at boot and leaves the feature off.

What happens after Google answers is decided here, not by Google:

- **Invite mode still holds.** With `PLATFORM_SIGNUP_MODE=invite`, a Google address that has no account gets one only while a pending, unexpired invitation exists for that exact address (case-folded, the same rule `POST /api/auth/sign-up/email` obeys). Anyone else is sent back to `/login` with a sentence saying sign-ups are by invitation, and nothing is created. An address Google itself has not verified is refused in either mode.
- **An existing account is linked** to Google only when Google has verified the address *and* the account's own address is verified — Better Auth's defaults, kept on purpose, because a password sign-up here needs no verified address and anyone can register somebody else's. Otherwise `/login` tells the person to reset the account's password *first*, then log in and verify the address, and only then use Google. The order matters: a password reset now signs out every session the old password opened (`revokeSessionsOnPasswordReset`, for every reset, not only this one), so whoever registered the address is shut out before Google is linked to it.
- **Only the sign-in itself is served.** With Google on, `/link-social`, `/get-access-token`, `/refresh-token` and `/account-info` answer 404: no page uses them.
- **A store's customer** — somebody who only ever used a store's login code — does not get into the admin through Google in either mode, unless they have been invited as staff or are already a member of a store.
- **Open `/login` on the `BETTER_AUTH_URL` host.** The cookie that ties Google's answer to the browser that asked is set on whichever host the button was pressed on, and Google always comes back to `BETTER_AUTH_URL`; pressed on another host (a `www.` that does not redirect, a preview URL), the round trip ends on `/login` with "expired or was interrupted".

## What is not built

Stripe subscriptions (deferred until Stripe test keys exist), carrier rates and labels, charging in more than one currency (markets adjust displayed prices only), and everything Appendix I of `docs/PLAN.md` lists as left out on purpose. Appendix U records what the Phase 6 hardening wave built and the gaps it knowingly left.
