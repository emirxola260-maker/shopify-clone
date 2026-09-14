import { describe, expect, it } from "vitest";
import { planGiftCardPayments } from "@/lib/commerce/gift-cards";
import {
  decryptGiftCardCode,
  encryptGiftCardCode,
  formatGiftCardCode,
  generateGiftCardCode,
  giftCardProblem,
  hashGiftCardCode,
  looksLikeGiftCardCode,
  normalizeGiftCardCode,
} from "@/server/modules/gift-cards";

describe("planGiftCardPayments", () => {
  it("uses cards in the order they were applied, each up to its balance", () => {
    expect(planGiftCardPayments(5000, 0, [{ id: "a", balance: 2000 }, { id: "b", balance: 10_000 }])).toEqual({
      payments: [{ giftCardId: "a", amount: 2000 }, { giftCardId: "b", amount: 3000 }],
      covered: 5000,
      amountDue: 0,
      payable: 5000,
    });
  });

  it("leaves the rest to another payment when the cards run out", () => {
    const plan = planGiftCardPayments(5000, 0, [{ id: "a", balance: 1200 }]);
    expect(plan).toMatchObject({ covered: 1200, amountDue: 3800 });
  });

  it("never pays for gift card lines", () => {
    // $50 order of which $30 is a gift card purchase: a $100 card pays only the other $20
    const plan = planGiftCardPayments(5000, 3000, [{ id: "a", balance: 10_000 }]);
    expect(plan).toEqual({ payments: [{ giftCardId: "a", amount: 2000 }], covered: 2000, amountDue: 3000, payable: 2000 });
  });

  it("a card that isn't needed pays nothing", () => {
    const plan = planGiftCardPayments(1000, 0, [{ id: "a", balance: 5000 }, { id: "b", balance: 5000 }]);
    expect(plan.payments).toEqual([{ giftCardId: "a", amount: 1000 }, { giftCardId: "b", amount: 0 }]);
    expect(planGiftCardPayments(0, 0, [{ id: "a", balance: 5000 }])).toMatchObject({ covered: 0, amountDue: 0 });
  });
});

describe("gift card codes", () => {
  it("generates 16 unambiguous characters", () => {
    const codes = new Set(Array.from({ length: 200 }, generateGiftCardCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
  });

  it("compares codes without spaces, dashes or case", () => {
    expect(normalizeGiftCardCode(" abcd-efgh jkmn pqrs ")).toBe("ABCDEFGHJKMNPQRS");
    expect(formatGiftCardCode("abcdefghjkmnpqrs")).toBe("ABCD EFGH JKMN PQRS");
    expect(hashGiftCardCode("abcd efgh jkmn pqrs")).toBe(hashGiftCardCode("ABCD-EFGH-JKMN-PQRS"));
    expect(looksLikeGiftCardCode("abcd efgh")).toBe(true);
    expect(looksLikeGiftCardCode("SUMMER-10%")).toBe(false);
    expect(looksLikeGiftCardCode("abc")).toBe(false);
  });

  it("keeps an encrypted copy that only this server can read", () => {
    process.env.BETTER_AUTH_SECRET ||= "test-secret";
    const sealed = encryptGiftCardCode("abcd efgh jkmn pqrs");
    expect(sealed).not.toContain("ABCD");
    expect(decryptGiftCardCode(sealed)).toBe("ABCDEFGHJKMNPQRS");
    const [v, iv, tag, data] = sealed.split(".");
    // a tampered payload doesn't decrypt
    expect(decryptGiftCardCode([v, iv, tag, `${data.slice(0, -2)}AA`].join("."))).toBeNull();
    expect(decryptGiftCardCode("garbage")).toBeNull();
    expect(decryptGiftCardCode(null)).toBeNull();
  });
});

describe("giftCardProblem", () => {
  const card = { enabled: true, deactivatedAt: null, expiresOn: null, balance: 500, currencyCode: "USD" };
  const now = new Date("2026-06-15T12:00:00Z");

  it("accepts a spendable card", () => {
    expect(giftCardProblem(card, "USD", now)).toBeNull();
  });

  it("works through the last day of its expiry date", () => {
    expect(giftCardProblem({ ...card, expiresOn: new Date("2026-06-15") }, "USD", now)).toBeNull();
    expect(giftCardProblem({ ...card, expiresOn: new Date("2026-06-14") }, "USD", now)).toBe("EXPIRED");
  });

  it("explains why a card can't be used", () => {
    expect(giftCardProblem({ ...card, enabled: false }, "USD", now)).toBe("DISABLED");
    expect(giftCardProblem({ ...card, balance: 0 }, "USD", now)).toBe("EMPTY");
    expect(giftCardProblem(card, "EUR", now)).toBe("CURRENCY");
  });
});
