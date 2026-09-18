import { createHmac, timingSafeEqual } from "node:crypto";
import { applyProviderEmailEvent, type ProviderEmailEvent } from "@/server/modules/notifications/bounces";

/**
 * The email provider's webhook (Resend, signed with the Svix scheme). Public and unauthenticated,
 * which makes the signature the only door — so it is checked over the **raw** body, before anything
 * parses it, and every failure answers a bare 401 that tells a prober nothing about which check it
 * failed.
 *
 * Four rules the shape of this file exists to keep:
 *
 *  1. **No secret means no door.** With `RESEND_WEBHOOK_SECRET` unset every request is refused.
 *     The tempting alternative — skip verification when unconfigured — turns a forgotten environment
 *     variable into an open endpoint that any stranger can use to silence a store's mail.
 *  2. **Verification is constant time, and the header may carry several signatures.** Svix rotates a
 *     secret by signing with both for a while, so `svix-signature` is a space-separated list of
 *     `v1,<base64>`; any one of them matching is a pass, and an unknown version is skipped rather
 *     than refused. `timingSafeEqual` compares the digests so the endpoint leaks nothing through how
 *     long it takes to say no.
 *  3. **A replay is refused by its clock.** The timestamp is signed, so a captured body cannot be
 *     re-sent later with a fresh one; five minutes either way is the window Svix documents, and the
 *     future half matters as much as the past half when a sender's clock is wrong.
 *  4. **`svix` is not a dependency and does not need to be.** The scheme is one HMAC over
 *     `${id}.${timestamp}.${body}`, and `node:crypto` is already here. (The `resend` SDK can verify
 *     too, but only through a client that wants an API key this route has no use for.)
 *
 * What the event then does — which store, which delivery row, which addresses — is
 * `applyProviderEmailEvent` in `src/server/modules/notifications/bounces.ts`.
 */

/** How far either way a signed timestamp may sit from now. */
const TOLERANCE_SECONDS = 5 * 60;

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  // the raw text, before any parse: the signature covers the bytes that were sent, not a re-encoding
  const body = await request.text();
  if (!secret || !verifySignature(secret, request.headers, body)) return new Response("Unauthorized", { status: 401 });

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const event = readEmailEvent(payload);
  // deliveries, opens, clicks, contacts, domains: signed and genuine, and nothing here acts on them
  if (!event) return Response.json({ received: true, ignored: true });

  try {
    const result = await applyProviderEmailEvent(event);
    if (result.status === "IGNORED") return Response.json({ received: true, ignored: true });
    return Response.json({ received: true, channel: result.channel, suppressed: result.suppressed.length });
  } catch (e) {
    // answer 5xx so the provider redelivers; applying an event twice is a no-op by construction
    console.error("[email webhook]", event.outcome, event.messageId, e instanceof Error ? e.message : String(e));
    return new Response("Webhook handler failed", { status: 500 });
  }
}

/**
 * The Svix signature scheme: HMAC-SHA256 over `${id}.${timestamp}.${body}` with the base64 body of
 * the `whsec_`-prefixed secret as the key, compared against every `v1` entry in the header.
 */
function verifySignature(secret: string, headers: Headers, body: string): boolean {
  // Svix's own headers, and the `webhook-*` spelling the Standard Webhooks spec gave the same fields
  const id = headers.get("svix-id") ?? headers.get("webhook-id");
  const timestamp = headers.get("svix-timestamp") ?? headers.get("webhook-timestamp");
  const header = headers.get("svix-signature") ?? headers.get("webhook-signature");
  if (!id || !timestamp || !header) return false;

  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > TOLERANCE_SECONDS) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();

  let matched = false;
  for (const entry of header.split(" ")) {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) continue;
    const given = Buffer.from(value, "base64");
    // the length check is not a shortcut around the constant-time compare: timingSafeEqual throws on
    // buffers of different lengths, and a wrong length is public information anyway
    if (given.length === expected.length && timingSafeEqual(given, expected)) matched = true;
  }
  return matched;
}

/** The two events that say something about an address, narrowed out of the provider's whole catalogue. */
function readEmailEvent(payload: unknown): ProviderEmailEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const { type, data } = payload as { type?: unknown; data?: unknown };
  if (type !== "email.bounced" && type !== "email.complained") return null;
  if (!data || typeof data !== "object") return null;

  const { email_id: emailId, to, bounce } = data as { email_id?: unknown; to?: unknown; bounce?: unknown };
  if (typeof emailId !== "string" || !emailId) return null;

  const detail = bounce && typeof bounce === "object" ? (bounce as { message?: unknown }).message : null;
  const bounceType = bounce && typeof bounce === "object" ? (bounce as { type?: unknown }).type : null;
  return {
    messageId: emailId,
    outcome: type === "email.bounced" ? "BOUNCED" : "COMPLAINED",
    bounceType: typeof bounceType === "string" ? bounceType : null,
    detail: typeof detail === "string" ? detail : null,
    addresses: Array.isArray(to) ? to.filter((t): t is string => typeof t === "string") : [],
  };
}
