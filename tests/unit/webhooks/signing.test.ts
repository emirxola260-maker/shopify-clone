import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * The signature a receiver checks, and the envelope the secret is stored in. Both are pure
 * functions of the environment, so they are cheap to pin down exactly.
 */

import { generateWebhookSecret, openSecret, sealSecret, secretLast4, signaturesMatch, signBody } from "@/server/modules/webhooks/secret";

beforeEach(() => {
  process.env.WEBHOOK_SECRET = "test-webhook-secret";
});

describe("signBody", () => {
  it("is base64 HMAC-SHA256 over the exact bytes sent", () => {
    const body = '{"apiVersion":"2026-09","topic":"orders/paid"}';
    const signature = signBody("whsec_abc", body);
    expect(signature).toBe(createHmac("sha256", "whsec_abc").update(body, "utf8").digest("base64"));
    // a fixed known answer, so a refactor that changes the encoding fails here
    expect(signature).toBe("Tg8L3m4NHAvkUw0tivy6cZWpXNSLVq+VIUwPjIswXog=");
  });

  it("changes when one byte of the body or of the secret changes", () => {
    const body = '{"a":1}';
    const base = signBody("whsec_abc", body);
    expect(signBody("whsec_abc", '{"a":2}')).not.toBe(base);
    expect(signBody("whsec_abd", body)).not.toBe(base);
    // re-serialized JSON is different bytes: this is why receivers must read the raw body
    expect(signBody("whsec_abc", JSON.stringify(JSON.parse(body), null, 2))).not.toBe(base);
  });

  it("compares in constant time without throwing on a length mismatch", () => {
    const signature = signBody("whsec_abc", "x");
    expect(signaturesMatch(signature, signature)).toBe(true);
    expect(signaturesMatch(signature, "short")).toBe(false);
  });
});

describe("the secret at rest", () => {
  it("round-trips through the sealed envelope", () => {
    const secret = generateWebhookSecret();
    expect(secret.startsWith("whsec_")).toBe(true);
    const sealed = sealSecret(secret);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain(secret);
    expect(openSecret(sealed)).toBe(secret);
  });

  it("returns null under a different server secret, so a rotation surfaces as a clear failure", () => {
    const sealed = sealSecret("whsec_kept");
    process.env.WEBHOOK_SECRET = "a-different-secret";
    expect(openSecret(sealed)).toBeNull();
  });

  it("returns null for anything that isn't one of our envelopes", () => {
    expect(openSecret(null)).toBeNull();
    expect(openSecret("")).toBeNull();
    expect(openSecret("not-an-envelope")).toBeNull();
    expect(openSecret("v2.a.b.c")).toBeNull();
  });

  it("shows the last four characters of the plaintext", () => {
    expect(secretLast4("whsec_abcdef1234")).toBe("1234");
  });
});
