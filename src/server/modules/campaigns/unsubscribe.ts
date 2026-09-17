import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { updateMarketingConsent } from "@/server/modules/customers";

/**
 * The capability in a campaign's footer: a signed statement that says "this address, on this store,
 * was mailed by this campaign, and may turn email marketing off".
 *
 * Shape and discipline copied from src/server/modules/webhooks/secret.ts — a key derived from a
 * dedicated secret with a fallback to BETTER_AUTH_SECRET, and a constant-time compare. The
 * differences are deliberate:
 *
 *  - **It never expires.** An unsubscribe link has to work for as long as the email exists, and an
 *    email exists forever. A link that stopped working would leave a reader who wants out with
 *    nowhere to go, which is exactly the failure this whole path is for.
 *  - **It is a bearer token**, like the order-status token and the cart recovery token before it.
 *    Anyone holding a forwarded campaign email can unsubscribe that customer. That is the trade
 *    every marketing platform makes, because requiring a login to unsubscribe is worse. It reads
 *    nothing: it names a store, a customer and a campaign, and reaches exactly one write.
 *  - **It only ever turns marketing off.** Eternal and bearer is fail-safe in that direction and
 *    fail-open in the other, so putting a customer back into `SUBSCRIBED` is not something this
 *    token can do: that needs the separate, short-lived undo capability below.
 *  - **Rotating the secret invalidates every live link.** CAMPAIGN_SECRET is documented in
 *    .env.example for that reason: pin it in production, because rotating BETTER_AUTH_SECRET
 *    without it silently turns every unsubscribe link ever sent into a 404.
 */

export type UnsubscribeClaim = { storeId: string; customerId: string; campaignId: string };

function signingKey() {
  const secret = process.env.CAMPAIGN_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("CAMPAIGN_SECRET or BETTER_AUTH_SECRET must be set to sign campaign unsubscribe links");
  return createHash("sha256").update(`shopcraft:campaign:${secret}`).digest();
}

const encode = (claim: UnsubscribeClaim) => Buffer.from(`${claim.storeId}:${claim.customerId}:${claim.campaignId}`, "utf8").toString("base64url");

/**
 * `v1~<payload>~<signature>`, one path segment, unreserved characters only.
 *
 * The separator is a tilde rather than a dot for a reason worth keeping: src/proxy.ts excludes any
 * path ending in `.<word>` from its storefront rewrite, so a dotted token made the URL look like a
 * static file and the whole page 404'd. base64url already spends `-` and `_`, which leaves `~`.
 */
export function signUnsubscribeToken(claim: UnsubscribeClaim): string {
  const payload = encode(claim);
  return `v1~${payload}~${createHmac("sha256", signingKey()).update(payload, "utf8").digest("base64url")}`;
}

/**
 * The claim inside a token, or null when the token is not one we minted. Every failure — a wrong
 * version, a flipped byte, a truncated signature, a token signed under another secret — returns
 * null and says nothing about which one it was.
 */
export function verifyUnsubscribeToken(token: string | null | undefined): UnsubscribeClaim | null {
  if (!token || token.length > 512) return null;
  const [version, payload, signature] = token.split("~");
  if (version !== "v1" || !payload || !signature) return null;

  const expected = Buffer.from(createHmac("sha256", signingKey()).update(payload, "utf8").digest("base64url"), "utf8");
  const given = Buffer.from(signature, "utf8");
  // length first: timingSafeEqual throws on a mismatch, and a truncated signature is the common case
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  const [storeId, customerId, campaignId, ...rest] = Buffer.from(payload, "base64url").toString("utf8").split(":");
  if (rest.length || !storeId || !customerId || !campaignId) return null;
  return { storeId, customerId, campaignId };
}

// ───────────── what the page does with a good token ─────────────

export type UnsubscribeTarget = { customerId: string; email: string; campaignTitle: string | null; subscribed: boolean };

/**
 * Who the token is about, scoped to the store the host resolved to. The caller has already checked
 * that `claim.storeId` is that store; passing both is what makes a token minted for another store a
 * 404 rather than a cross-tenant read.
 */
export async function unsubscribeTarget(storeId: string, claim: UnsubscribeClaim): Promise<UnsubscribeTarget | null> {
  const customer = await db.customer.findFirst({ where: { id: claim.customerId, storeId }, select: { id: true, email: true, emailMarketingState: true } });
  if (!customer?.email) return null;
  const campaign = await db.campaign.findFirst({ where: { id: claim.campaignId, storeId }, select: { title: true } });
  return { customerId: customer.id, email: customer.email, campaignTitle: campaign?.title ?? null, subscribed: customer.emailMarketingState === "SUBSCRIBED" };
}

/**
 * Turn email marketing off for the customer a token names.
 *
 * It delegates to updateMarketingConsent(), which locks the customer row, writes the
 * `email_marketing_consent` entry on their timeline and emits `customers/update` — so the admin's
 * consent control, the customer's own account page and this page all end up writing the same thing
 * in the same way. The opt-in level is carried over unchanged: unsubscribing says nothing about how
 * the customer originally said yes.
 */
export async function applyUnsubscribe(storeId: string, claim: UnsubscribeClaim): Promise<{ changed: boolean }> {
  return setConsent(storeId, claim, "UNSUBSCRIBED");
}

/**
 * The way back, offered on the confirmation page for the reader who clicked by mistake.
 *
 * Its caller must hold a *resubscribe* token (below), never the campaign token: this writes consent
 * on, and a capability that grants consent may not be one that lives as long as an email does.
 */
export async function applyResubscribe(storeId: string, claim: UnsubscribeClaim): Promise<{ changed: boolean }> {
  return setConsent(storeId, claim, "SUBSCRIBED");
}

// ───────────── the undo, which is a different capability ─────────────

/**
 * How long the undo offered with a successful unsubscribe stays good. Long enough for "that was the
 * wrong button", far too short to be a standing permission somebody can come back to.
 */
export const RESUBSCRIBE_TTL_MS = 30 * 60_000;
/** A clock that ran backwards a little is a stale token, not a fresh one. */
const CLOCK_SLACK_MS = 60_000;

/**
 * The only credential that can move a customer *into* `SUBSCRIBED` from the unsubscribe page.
 *
 * The campaign token is deliberately eternal, because an unsubscribe link has to work for as long as
 * the email does. Letting that same token grant consent would mean anyone who ever held a copy of
 * any campaign email — a forward, a shared or an archived mailbox, the URL still sitting in browser
 * history — could restore consent a customer withdrew, years later, and the timeline would record it
 * as the customer's own doing (`userId: null`, "from a link in the campaign …"). A store's record of
 * consent would then be worth nothing.
 *
 * So the grant direction has its own token: minted only inside the answer to a successful
 * unsubscribe, carrying the moment it was minted, and signed over `u1:<payload>` so that no campaign
 * token can be replayed as one (their payloads differ in field count as well, which is belt and
 * braces). It is not stored anywhere, so it is not single-use in the strict sense; the half hour is
 * what bounds it.
 */
export function signResubscribeToken(claim: UnsubscribeClaim, issuedAt: number = Date.now()): string {
  const payload = Buffer.from(`${claim.storeId}:${claim.customerId}:${claim.campaignId}:${issuedAt}`, "utf8").toString("base64url");
  return `u1~${payload}~${undoSignature(payload)}`;
}

const undoSignature = (payload: string) => createHmac("sha256", signingKey()).update(`u1:${payload}`, "utf8").digest("base64url");

/** The claim inside a live undo token, or null — for a bad signature, a wrong shape, or an old one. */
export function verifyResubscribeToken(token: string | null | undefined, now: number = Date.now()): UnsubscribeClaim | null {
  if (!token || token.length > 512) return null;
  const [version, payload, signature] = token.split("~");
  if (version !== "u1" || !payload || !signature) return null;

  const expected = Buffer.from(undoSignature(payload), "utf8");
  const given = Buffer.from(signature, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  const [storeId, customerId, campaignId, issuedAt, ...rest] = Buffer.from(payload, "base64url").toString("utf8").split(":");
  if (rest.length || !storeId || !customerId || !campaignId || !issuedAt || !/^\d+$/.test(issuedAt)) return null;
  const age = now - Number(issuedAt);
  if (age < -CLOCK_SLACK_MS || age > RESUBSCRIBE_TTL_MS) return null;
  return { storeId, customerId, campaignId };
}

async function setConsent(storeId: string, claim: UnsubscribeClaim, state: "SUBSCRIBED" | "UNSUBSCRIBED") {
  const customer = await db.customer.findFirst({ where: { id: claim.customerId, storeId }, select: { id: true, emailMarketingOptInLevel: true } });
  if (!customer) throw new UserError("This link is no longer valid");
  const campaign = await db.campaign.findFirst({ where: { id: claim.campaignId, storeId }, select: { id: true, title: true } });
  return updateMarketingConsent(
    storeId,
    customer.id,
    // resubscribing from an email is a single opt-in: they clicked a link, they did not confirm twice
    { state, optInLevel: state === "SUBSCRIBED" ? "SINGLE_OPT_IN" : customer.emailMarketingOptInLevel },
    null,
    campaign ? { campaignId: campaign.id, campaignTitle: campaign.title } : undefined,
  );
}
