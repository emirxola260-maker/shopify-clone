"use server";

import { headers } from "next/headers";
import { anonKeyFromHeaders, consume } from "@/server/api/rate-limit";
import { applyResubscribe, applyUnsubscribe, verifyUnsubscribeToken, type UnsubscribeClaim } from "@/server/modules/campaigns/unsubscribe";
import { fail, guarded, type ActionResult } from "@/lib/action";

/**
 * What the unsubscribe page's two buttons call.
 *
 * The token is the whole capability: there is no session here and nothing takes a customer id from
 * the browser. It is verified again on every call — the page having rendered proves nothing about
 * what is posted back.
 *
 * The rate windows are keyed with anonKeyFromHeaders under their own "campaign:" namespace, never
 * the shared "anon:" one that /api/storefront/search spends at 600 a minute: a shopper's typing must
 * not be able to drown out an unsubscribe, and a script guessing signatures must not be able to
 * drown out search.
 *
 * There are two of them, because one budget cannot do both jobs. A token that does not verify is the
 * guessing case and gets a deliberately tight, shared window — that is what makes hunting for a
 * signature pointless rather than merely improbable. A token that *does* verify belongs to a real
 * reader of a real email, and gets a generous window scoped to that reader's store, the way
 * src/storefront/review-actions.ts scopes its own: without the store in the key, and without a
 * trusted proxy in front (rate-limit.ts hashes every caller to "unknown" then), one busy store's
 * readers would spend the whole deployment's allowance and a genuine unsubscribe would be told to
 * come back in a minute. That is the one page that has to work.
 */

const BUSY = "Too many requests just now. Try again in a minute.";
const BAD_LINK = "This link is no longer valid. Ask the store to unsubscribe you instead.";
/** Tokens that do not verify, shared across the deployment: nothing legitimate lands here. */
const GUESSES_PER_MINUTE = 20;
/** Confirmations from readers holding a real token, per store. */
const CONFIRMATIONS_PER_MINUTE = 120;

export type ConsentChange = { state: "SUBSCRIBED" | "UNSUBSCRIBED" };

/**
 * Spend the window this token belongs in. Kept free of function arguments on purpose: a "use server"
 * module compiles every function in it through the server-actions transform, and a higher-order
 * helper taking a callback made Turbopack panic outright on this route.
 */
async function allowed(claim: UnsubscribeClaim | null): Promise<boolean> {
  const key = claim ? `campaign:unsubscribe:${claim.storeId}` : "campaign:unsubscribe:guess";
  const window = await consume(anonKeyFromHeaders(await headers(), key), claim ? CONFIRMATIONS_PER_MINUTE : GUESSES_PER_MINUTE);
  return window.allowed;
}

export async function unsubscribeAction(token: string): Promise<ActionResult<ConsentChange>> {
  const claim = verifyUnsubscribeToken(token);
  if (!(await allowed(claim))) return fail(BUSY);
  if (!claim) return fail(BAD_LINK);
  return guarded(async () => {
    await applyUnsubscribe(claim.storeId, claim);
    return { state: "UNSUBSCRIBED" as const };
  });
}

export async function resubscribeAction(token: string): Promise<ActionResult<ConsentChange>> {
  const claim = verifyUnsubscribeToken(token);
  if (!(await allowed(claim))) return fail(BUSY);
  if (!claim) return fail(BAD_LINK);
  return guarded(async () => {
    await applyResubscribe(claim.storeId, claim);
    return { state: "SUBSCRIBED" as const };
  });
}
