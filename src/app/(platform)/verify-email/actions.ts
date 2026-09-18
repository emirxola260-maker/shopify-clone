"use server";

import { headers } from "next/headers";
import * as z from "zod";
import { auth } from "@/server/auth";
import { anonKeyFromHeaders, anonKeysArePerCaller, consume } from "@/server/api/rate-limit";
import { fail, guarded, parseInput, UserError, type ActionResult } from "@/lib/action";

/**
 * Ask for another verification link, from the page the last one landed on.
 *
 * Two rules hold this form together.
 *
 * **The answer never depends on the address.** An address with no account, one that is already
 * verified and one still waiting all get the same sentence back, so nobody can use this form to
 * find out who has an account here. Better Auth's own endpoint holds the same line from the other
 * side — it signs a throwaway token and waits out a constant-time floor when there is nobody to
 * mail (`/send-verification-email`, email-verification.mjs) — so the shapes match whatever the
 * caller measures.
 *
 * **It spends a rate window.** This is an unauthenticated form whose whole job is to make the
 * platform send an email to an address the caller typed: somebody else's inbox, and our sending
 * reputation. It is counted per caller like the campaign test send is, under its own namespace so
 * it neither drowns nor is drowned by the API surface's shared budget — and under our own counter
 * rather than Better Auth's, whose limiter is off outside production by design.
 */

/**
 * New links a minute. Enough for a fat-fingered address, not for a mailing.
 *
 * Which number applies depends on what the key can see. Behind a proxy whose headers we trust the
 * key is per caller, and 3 is generous for one person waiting on one email. Without one, every
 * anonymous caller hashes to the same "unknown" bucket (see `anonKeyFromHeaders`), and a limit of 3
 * would let one visitor's mistyped address stop everybody else's resend for the rest of the minute —
 * so the shared bucket gets a ceiling that still guards the sending reputation without being a lock.
 * It is the same trade `EVENTS_LIMIT_PER_MINUTE` makes, stated here rather than left to be found.
 */
const RESENDS_PER_CALLER_PER_MINUTE = 3;
const RESENDS_SHARED_PER_MINUTE = 30;

const resendSchema = z.object({
  email: z.string({ error: "Enter your email address" }).trim().toLowerCase().max(254, "Use a shorter email address").pipe(z.email("Enter a valid email address")),
});

export async function resendVerificationEmailAction(email: unknown): Promise<ActionResult<{ email: string }>> {
  const parsed = parseInput(resendSchema, { email });
  if (!parsed.ok) return fail(parsed.fieldErrors.email?.[0] ?? parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const limit = anonKeysArePerCaller() ? RESENDS_PER_CALLER_PER_MINUTE : RESENDS_SHARED_PER_MINUTE;
    const window = await consume(anonKeyFromHeaders(await headers(), "verify-email"), limit);
    if (!window.allowed) throw new UserError("Too many requests just now. Try again in a minute.");
    try {
      // no headers passed on purpose: this call carries no session, which is the branch of the
      // endpoint that treats every address alike. The link it builds is pointed back at this page by
      // sendVerificationEmail in src/server/auth.ts.
      await auth.api.sendVerificationEmail({ body: { email: parsed.data.email, callbackURL: "/verify-email" } });
    } catch (e) {
      // Better Auth only reaches the transport for an address that exists and is unverified, so a
      // transport failure raised from here would answer "this address has an account" — the one thing
      // this form must never say. `guarded()` converts only AuthError and UserError, so letting it out
      // would also leave the form's own `await` rejecting and the visitor looking at nothing at all.
      console.error("[verify-email] resend failed", e);
    }
    return { email: parsed.data.email };
  });
}
