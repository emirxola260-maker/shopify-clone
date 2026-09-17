"use server";

import { headers } from "next/headers";
import * as z from "zod";
import { anonKeyFromHeaders, consume } from "@/server/api/rate-limit";
import { getStorefrontCustomer } from "@/server/modules/customer-accounts/session";
import { getTheme } from "@/server/storefront/queries";
import { isLocked } from "@/server/storefront/lock";
import { submitReview } from "@/server/modules/reviews";
import { kickJobs } from "@/server/jobs/kick";
import { HONEYPOT_FIELD, REVIEWS_PER_ADDRESS_PER_MINUTE, REVIEWS_PER_STORE_PER_MINUTE, looksAutomated, templateTakesReviews } from "@/lib/commerce/reviews";
import { fail, guarded, ok, parseInput, type ActionResult } from "@/lib/action";
import { submitReviewSchema } from "@/lib/schemas/reviews";

/**
 * The storefront review form's action, next to password-actions.ts and checkout-actions.ts.
 *
 * It is the only place on the storefront that writes a row for an anonymous visitor, so it is the
 * only place that has to be careful about it. In order:
 *  1. a submission that looks automated — honeypot filled, or posted faster than a person can read
 *     the form — gets the same cheerful answer a real one does and writes nothing. Telling a bot
 *     which check caught it is telling it how to pass next time. This is first because it costs no
 *     query, so a script cannot make us spend the database on it.
 *  2. two rate-limit windows, both under their own namespace. Never `anon:` —
 *     /api/storefront/search spends that key at 600 a minute, so sharing it would let a shopper's
 *     typing eat the review budget, or the reverse.
 *  3. a store that is not offering the form is not collecting reviews, so it does not get a queue
 *     full of them: the published product template has to draw the section with "Let visitors write
 *     a review" on, and a store still behind its password curtain is not open to anyone who has not
 *     typed the password.
 *  4. the reviewer is whoever the *session* says, resolved from the store's own host. Nothing the
 *     form posts can make a review verified.
 *
 * Nothing is published, so no cache tag is expired and the page the visitor is looking at does not
 * change. The queue is kicked afterwards, which is what sends the staff notification.
 */

const idSchema = z.string().trim().min(1).max(64);

const BUSY = "Too many reviews just now. Try again in a minute.";
const THANKS = "Thanks — your review appears once the store has approved it.";
const NOT_COLLECTING = "This store isn't taking reviews right now";

export type ReviewSubmission = { message: string };

export async function submitProductReviewAction(storeId: unknown, productId: unknown, raw: unknown): Promise<ActionResult<ReviewSubmission>> {
  const store = idSchema.safeParse(storeId);
  const product = idSchema.safeParse(productId);
  if (!store.success || !product.success) return fail(NOT_COLLECTING);

  // (1) before anything is parsed or queried: the two checks a person always passes
  const form = (raw ?? {}) as Record<string, unknown>;
  if (looksAutomated({ honeypot: typeof form[HONEYPOT_FIELD] === "string" ? (form[HONEYPOT_FIELD] as string) : null, elapsedMs: typeof form.elapsedMs === "number" ? form.elapsedMs : null })) {
    return ok({ message: THANKS });
  }

  // guarded() only converts UserError and AuthError, so the form's own mistakes are caught here
  const parsed = parseInput(submitReviewSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);

  // (2) the windows
  const requestHeaders = await headers();
  const perAddress = await consume(anonKeyFromHeaders(requestHeaders, `reviews:${store.data}`), REVIEWS_PER_ADDRESS_PER_MINUTE);
  if (!perAddress.allowed) return fail(BUSY);
  const perStore = await consume(`reviews:store:${store.data}`, REVIEWS_PER_STORE_PER_MINUTE);
  if (!perStore.allowed) return fail(BUSY);

  // (3) a store that does not offer the form does not collect reviews. The *published* template is
  // what counts, which is also the honest answer for the theme editor's preview: the form it draws
  // from an unpublished draft is refused here until the merchant publishes the section. The
  // section's own "Let visitors write a review" setting is read too, because a crafted call must be
  // able to reach no further than the page a visitor is shown.
  const theme = await getTheme(store.data);
  if (!templateTakesReviews(theme.templates.PRODUCT)) return fail(NOT_COLLECTING);
  // and a store that has not opened yet is not taking anything: resolveStorefront sends a visitor
  // without the unlock cookie to the password page, and this action is the one storefront write
  // that never goes through it. A visitor who typed the password carries the cookie and is fine.
  if (await isLocked(store.data)) return fail(NOT_COLLECTING);

  // (4) who is writing, according to the session rather than the form
  const customer = await getStorefrontCustomer(store.data);

  const result = await guarded(async () => {
    await submitReview(store.data, product.data, parsed.data, { customerId: customer?.id ?? null });
    return { message: THANKS };
  });
  // the review committed with its SEND_EMAIL job; run it now rather than at the next cron tick
  if (result.ok) kickJobs();
  return result;
}
