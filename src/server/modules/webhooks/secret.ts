import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The signing secret of one endpoint.
 *
 * It is shown to the merchant once and then only as its last four characters, but it is genuinely
 * recoverable server-side: we sign every delivery with it. "Shown once" is a UI discipline, not a
 * cryptographic one, and the screen says so rather than implying otherwise.
 *
 * At rest it is sealed with AES-256-GCM under a key derived from WEBHOOK_SECRET (falling back to
 * BETTER_AUTH_SECRET) — the same envelope shape as the gift-card codes in
 * src/server/modules/gift-cards/index.ts. The duplication is deliberate: sharing a helper would mean
 * touching Phase 3's encrypted codes for no user-visible gain.
 */

const PREFIX = "whsec_";

/** 32 random bytes, base64url, with a prefix so a leaked string is recognisable in a log. */
export function generateWebhookSecret() {
  return `${PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** The last four characters, which is all the admin shows after creation. */
export function secretLast4(secret: string) {
  return secret.slice(-4);
}

function encryptionKey() {
  const secret = process.env.WEBHOOK_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("WEBHOOK_SECRET or BETTER_AUTH_SECRET must be set to store webhook signing secrets");
  return createHash("sha256").update(`shopcraft:webhook:${secret}`).digest();
}

export function sealSecret(plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

/**
 * Null when the stored secret can't be opened — which really means the server secret was rotated
 * without WEBHOOK_SECRET having been pinned. Callers surface that as a delivery failure asking the
 * merchant to rotate the endpoint's secret; it is never a silent skip.
 */
export function openSecret(sealed: string | null): string | null {
  if (!sealed) return null;
  const [version, iv, tag, data] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * base64(HMAC-SHA256(secret, rawBody)) over the exact bytes that are sent, so a receiver can verify
 * the raw request body before parsing it. The key is the secret's own characters (utf-8), which is
 * what the merchant copied out of the admin.
 */
export function signBody(secret: string, rawBody: string) {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

/** Constant-time compare of two signatures (used by the tests and by anything that verifies ours). */
export function signaturesMatch(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
