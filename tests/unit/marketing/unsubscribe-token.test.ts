import { afterEach, describe, expect, it } from "vitest";
import { RESUBSCRIBE_TTL_MS, signResubscribeToken, signUnsubscribeToken, verifyResubscribeToken, verifyUnsubscribeToken } from "@/server/modules/campaigns/unsubscribe";

/**
 * The unsubscribe token is a bearer capability with no expiry, so the only thing standing between a
 * guess and somebody's consent is the signature. These pin that it is checked, that nothing about a
 * bad token says which part of it was wrong, and that a token minted for one store names that store
 * and not the one presenting it.
 */

const CLAIM = { storeId: "store-a", customerId: "cus-1", campaignId: "camp-1" };
const original = process.env.CAMPAIGN_SECRET;

afterEach(() => {
  if (original === undefined) delete process.env.CAMPAIGN_SECRET;
  else process.env.CAMPAIGN_SECRET = original;
});

describe("signUnsubscribeToken / verifyUnsubscribeToken", () => {
  it("round-trips the store, the customer and the campaign", () => {
    expect(verifyUnsubscribeToken(signUnsubscribeToken(CLAIM))).toEqual(CLAIM);
  });

  it("is one URL-safe path segment with no dot in it (src/proxy.ts would take a dotted path for a file)", () => {
    const token = signUnsubscribeToken(CLAIM);
    expect(token).toMatch(/^v1~[A-Za-z0-9_-]+~[A-Za-z0-9_-]+$/);
    expect(encodeURIComponent(token)).toBe(token);
    expect(token).not.toContain(".");
  });

  it("refuses a flipped byte in the payload", () => {
    const [version, payload, signature] = signUnsubscribeToken(CLAIM).split("~");
    const flipped = `${payload.slice(0, -1)}${payload.at(-1) === "A" ? "B" : "A"}`;
    expect(verifyUnsubscribeToken(`${version}~${flipped}~${signature}`)).toBeNull();
  });

  it("refuses a truncated signature", () => {
    const token = signUnsubscribeToken(CLAIM);
    expect(verifyUnsubscribeToken(token.slice(0, -4))).toBeNull();
  });

  it("refuses a token with no signature at all, and rubbish", () => {
    expect(verifyUnsubscribeToken("")).toBeNull();
    expect(verifyUnsubscribeToken(null)).toBeNull();
    expect(verifyUnsubscribeToken("v1~abc")).toBeNull();
    expect(verifyUnsubscribeToken("not-a-token")).toBeNull();
    // a version we have never minted is refused rather than guessed at
    expect(verifyUnsubscribeToken(signUnsubscribeToken(CLAIM).replace(/^v1~/, "v2~"))).toBeNull();
  });

  it("refuses a token minted under a different secret", () => {
    process.env.CAMPAIGN_SECRET = "first-secret";
    const token = signUnsubscribeToken(CLAIM);
    process.env.CAMPAIGN_SECRET = "second-secret";
    expect(verifyUnsubscribeToken(token)).toBeNull();
    // and the same secret back again makes it good, which is why rotating it is a documented cost
    process.env.CAMPAIGN_SECRET = "first-secret";
    expect(verifyUnsubscribeToken(token)).toEqual(CLAIM);
  });

  it("names the store it was minted for, so another store's page can refuse it", () => {
    const claim = verifyUnsubscribeToken(signUnsubscribeToken(CLAIM));
    // the page compares this against the store its host resolved to and 404s when they differ
    expect(claim?.storeId).toBe("store-a");
    expect(claim?.storeId).not.toBe("store-b");
  });

  it("still verifies a year later: an unsubscribe link has to work as long as the email exists", () => {
    const token = signUnsubscribeToken(CLAIM);
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 365 * 86_400_000;
      expect(verifyUnsubscribeToken(token)).toEqual(CLAIM);
    } finally {
      Date.now = realNow;
    }
  });

  it("refuses an absurdly long token before it hashes anything", () => {
    expect(verifyUnsubscribeToken(`v1~${"a".repeat(600)}~b`)).toBeNull();
  });
});

/**
 * The undo is a *different* capability, and these pin the asymmetry that makes the eternal token
 * safe: the link in an email can always take consent away and can never give it back.
 */
describe("signResubscribeToken / verifyResubscribeToken", () => {
  it("round-trips the same claim while it is fresh", () => {
    expect(verifyResubscribeToken(signResubscribeToken(CLAIM))).toEqual(CLAIM);
  });

  it("is one URL-safe path segment, under its own version", () => {
    const token = signResubscribeToken(CLAIM);
    expect(token).toMatch(/^u1~[A-Za-z0-9_-]+~[A-Za-z0-9_-]+$/);
    expect(encodeURIComponent(token)).toBe(token);
  });

  it("expires, which is the whole difference from the campaign token", () => {
    const issuedAt = Date.now();
    const token = signResubscribeToken(CLAIM, issuedAt);
    expect(verifyResubscribeToken(token, issuedAt + RESUBSCRIBE_TTL_MS - 1)).toEqual(CLAIM);
    expect(verifyResubscribeToken(token, issuedAt + RESUBSCRIBE_TTL_MS + 1)).toBeNull();
    expect(verifyResubscribeToken(token, issuedAt + 365 * 86_400_000)).toBeNull();
    // and a clock that ran backwards does not mint freshness either
    expect(verifyResubscribeToken(token, issuedAt - 120_000)).toBeNull();
  });

  it("refuses a campaign token, however valid that token is elsewhere", () => {
    const campaign = signUnsubscribeToken(CLAIM);
    // the years-old link in an email cannot resubscribe anybody, by any spelling of it
    expect(verifyResubscribeToken(campaign)).toBeNull();
    expect(verifyResubscribeToken(campaign.replace(/^v1~/, "u1~"))).toBeNull();
    // nor the other way round: an undo token is not an unsubscribe link
    const undo = signResubscribeToken(CLAIM);
    expect(verifyUnsubscribeToken(undo)).toBeNull();
    expect(verifyUnsubscribeToken(undo.replace(/^u1~/, "v1~"))).toBeNull();
  });

  it("refuses a flipped byte, a truncated signature and rubbish", () => {
    const [version, payload, signature] = signResubscribeToken(CLAIM).split("~");
    const flipped = `${payload.slice(0, -1)}${payload.at(-1) === "A" ? "B" : "A"}`;
    expect(verifyResubscribeToken(`${version}~${flipped}~${signature}`)).toBeNull();
    expect(verifyResubscribeToken(signResubscribeToken(CLAIM).slice(0, -4))).toBeNull();
    expect(verifyResubscribeToken("")).toBeNull();
    expect(verifyResubscribeToken(null)).toBeNull();
    expect(verifyResubscribeToken("u1~abc")).toBeNull();
    expect(verifyResubscribeToken(`u1~${"a".repeat(600)}~b`)).toBeNull();
  });

  it("refuses one minted under a different secret", () => {
    process.env.CAMPAIGN_SECRET = "first-secret";
    const token = signResubscribeToken(CLAIM);
    process.env.CAMPAIGN_SECRET = "second-secret";
    expect(verifyResubscribeToken(token)).toBeNull();
  });
});
