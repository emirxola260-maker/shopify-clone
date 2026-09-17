import { describe, expect, it } from "vitest";
import {
  BODY_MAX,
  EMPTY_RATING_COUNTS,
  HONEYPOT_FIELD,
  MIN_DWELL_MS,
  NAME_MAX,
  TITLE_MAX,
  averageRating,
  looksAutomated,
  ratingBreakdown,
  ratingLabel,
  ratingSum,
  reviewCountLabel,
  reviewStatusLabel,
  starFill,
  templateShowsReviews,
  templateTakesReviews,
  totalRatings,
  type RatingCounts,
} from "@/lib/commerce/reviews";
import { moderateReviewsSchema, replyReviewSchema, submitReviewSchema } from "@/lib/schemas/reviews";

/**
 * The pure half of product reviews (docs/PLAN.md Appendix S): the rating arithmetic the star row
 * and the JSON-LD both read, the two bot checks, the theme gate, and what the form is allowed to
 * send. Nothing here touches a database or a clock.
 */

const counts = (over: Partial<RatingCounts>): RatingCounts => ({ ...EMPTY_RATING_COUNTS, ...over });

describe("averageRating", () => {
  it("is null with nothing published, because 0 would be the worst rating", () => {
    expect(averageRating(0, 0)).toBeNull();
    expect(averageRating(17, 0)).toBeNull();
  });

  it("rounds to one decimal", () => {
    expect(averageRating(17, 4)).toBe(4.3); // 4.25 → 4.3
    expect(averageRating(13, 3)).toBe(4.3); // 4.333… → 4.3
    expect(averageRating(14, 3)).toBe(4.7); // 4.666… → 4.7
    expect(averageRating(5, 1)).toBe(5);
  });

  it("reads the same numbers a groupBy gives", () => {
    const c = counts({ 5: 3, 4: 1 });
    expect(totalRatings(c)).toBe(4);
    expect(ratingSum(c)).toBe(19);
    expect(averageRating(ratingSum(c), totalRatings(c))).toBe(4.8);
  });
});

describe("ratingBreakdown", () => {
  it("lists 5 down to 1, even for the stars nobody gave", () => {
    expect(ratingBreakdown(counts({ 5: 1 })).map((r) => r.rating)).toEqual([5, 4, 3, 2, 1]);
  });

  it("is all zeroes when nothing is published", () => {
    expect(ratingBreakdown(EMPTY_RATING_COUNTS).every((r) => r.percent === 0 && r.count === 0)).toBe(true);
  });

  it("adds up to 100 even when the shares do not divide", () => {
    for (const c of [counts({ 5: 1, 4: 1, 3: 1 }), counts({ 5: 2, 1: 1 }), counts({ 5: 1, 4: 1, 3: 1, 2: 1, 1: 1 }), counts({ 4: 7 })]) {
      expect(ratingBreakdown(c).reduce((s, r) => s + r.percent, 0)).toBe(100);
    }
  });

  it("gives the leftover point to the largest share, not the first row", () => {
    const rows = ratingBreakdown(counts({ 5: 2, 4: 1 }));
    expect(rows.find((r) => r.rating === 5)!.percent).toBe(67);
    expect(rows.find((r) => r.rating === 4)!.percent).toBe(33);
  });
});

describe("starFill", () => {
  it("fills a star once the average reaches it", () => {
    expect([1, 2, 3, 4, 5].map((p) => starFill(5, p))).toEqual(["full", "full", "full", "full", "full"]);
    expect([1, 2, 3, 4, 5].map((p) => starFill(4, p))).toEqual(["full", "full", "full", "full", "empty"]);
  });

  it("halves a star at its middle, and not before", () => {
    expect(starFill(4.5, 5)).toBe("half");
    expect(starFill(4.4, 5)).toBe("empty");
    expect(starFill(4.3, 5)).toBe("empty");
    expect(starFill(4.9, 5)).toBe("half");
    expect(starFill(0.5, 1)).toBe("half");
  });

  it("draws nothing for no rating at all", () => {
    expect([1, 2, 3, 4, 5].map((p) => starFill(null, p))).toEqual(["empty", "empty", "empty", "empty", "empty"]);
  });
});

describe("labels", () => {
  it("names the rating rather than the shapes", () => {
    expect(ratingLabel(4.3, 7)).toBe("Rated 4.3 out of 5");
    expect(ratingLabel(5, 1)).toBe("Rated 5.0 out of 5");
    expect(ratingLabel(null, 0)).toBe("No reviews yet");
  });

  it("counts reviews in English", () => {
    expect(reviewCountLabel(1)).toBe("1 review");
    expect(reviewCountLabel(0)).toBe("0 reviews");
    expect(reviewCountLabel(12)).toBe("12 reviews");
  });

  it("falls back to the raw status it was given", () => {
    expect(reviewStatusLabel("PENDING")).toBe("Pending");
    expect(reviewStatusLabel("SOMETHING_ELSE")).toBe("SOMETHING_ELSE");
  });
});

describe("looksAutomated", () => {
  it("catches a filled honeypot, whitespace aside", () => {
    expect(looksAutomated({ honeypot: "http://spam.example" })).toBe(true);
    expect(looksAutomated({ honeypot: "   " })).toBe(false);
    expect(looksAutomated({ honeypot: "" })).toBe(false);
    expect(looksAutomated({})).toBe(false);
  });

  it("catches a submission that arrives faster than the form can be read", () => {
    expect(looksAutomated({ elapsedMs: 0 })).toBe(true);
    expect(looksAutomated({ elapsedMs: MIN_DWELL_MS - 1 })).toBe(true);
    expect(looksAutomated({ elapsedMs: MIN_DWELL_MS })).toBe(false);
    expect(looksAutomated({ elapsedMs: 60_000 })).toBe(false);
  });

  it("tolerates a browser that never reported a dwell time", () => {
    expect(looksAutomated({ elapsedMs: null })).toBe(false);
    expect(looksAutomated({ elapsedMs: undefined, honeypot: "" })).toBe(false);
  });
});

describe("templateShowsReviews", () => {
  const section = { type: "product-reviews", settings: {} };

  it("is false for a template that has no reviews section", () => {
    expect(templateShowsReviews(null)).toBe(false);
    expect(templateShowsReviews(undefined)).toBe(false);
    expect(templateShowsReviews({ sections: { main: { type: "main-product" } }, order: ["main"] })).toBe(false);
  });

  it("is true once the section is there", () => {
    expect(templateShowsReviews({ sections: { main: { type: "main-product" }, r: section }, order: ["main", "r"] })).toBe(true);
  });

  it("counts a section switched off in the theme editor as absent, which is what the visitor sees", () => {
    expect(templateShowsReviews({ sections: { r: { ...section, disabled: true } }, order: ["r"] })).toBe(false);
  });

  it("ignores a section that is not in the template's order", () => {
    expect(templateShowsReviews({ sections: { r: section }, order: [] })).toBe(true); // no order at all: read the sections
    expect(templateShowsReviews({ sections: { main: { type: "main-product" }, r: section }, order: ["main"] })).toBe(false);
  });
});

describe("templateTakesReviews", () => {
  const section = { type: "product-reviews", settings: {} };
  const template = (settings: Record<string, unknown>) => ({ sections: { r: { type: "product-reviews", settings } }, order: ["r"] });

  it("follows templateShowsReviews for a template with no section a visitor can see", () => {
    expect(templateTakesReviews(null)).toBe(false);
    expect(templateTakesReviews({ sections: { main: { type: "main-product" } }, order: ["main"] })).toBe(false);
    expect(templateTakesReviews({ sections: { r: { ...section, disabled: true } }, order: ["r"] })).toBe(false);
  });

  it("is true for a section that draws the form, including one that never stored the setting", () => {
    expect(templateTakesReviews(template({}))).toBe(true);
    expect(templateTakesReviews(template({ show_form: true }))).toBe(true);
  });

  it("is false once the merchant unticks the form, though the section still shows the reviews", () => {
    const off = template({ show_form: false });
    expect(templateTakesReviews(off)).toBe(false);
    // the ratings the page already shows are still real, so the JSON-LD gate stays open
    expect(templateShowsReviews(off)).toBe(true);
  });
});

describe("submitReviewSchema", () => {
  const valid = { rating: 5, title: "  Lovely  ", body: "  Exactly as described.  ", authorName: "  Ada  ", email: "  ADA@Example.COM " };

  it("takes a complete submission, trimmed and lower-cased", () => {
    const parsed = submitReviewSchema.parse(valid);
    expect(parsed).toMatchObject({ rating: 5, title: "Lovely", body: "Exactly as described.", authorName: "Ada", email: "ada@example.com" });
  });

  it("refuses a rating outside the five stars the form offers", () => {
    for (const rating of [0, 6, -1, 4.5]) expect(submitReviewSchema.safeParse({ ...valid, rating }).success).toBe(false);
    for (const rating of [1, 2, 3, 4, 5]) expect(submitReviewSchema.safeParse({ ...valid, rating }).success).toBe(true);
  });

  it("insists on words, a name and a real address", () => {
    expect(submitReviewSchema.safeParse({ ...valid, body: "   " }).success).toBe(false);
    expect(submitReviewSchema.safeParse({ ...valid, authorName: "" }).success).toBe(false);
    expect(submitReviewSchema.safeParse({ ...valid, email: "not-an-address" }).success).toBe(false);
  });

  it("treats a blank headline as no headline", () => {
    expect(submitReviewSchema.parse({ ...valid, title: "   " }).title).toBeNull();
    expect(submitReviewSchema.parse({ ...valid, title: undefined }).title).toBeNull();
  });

  it("holds every field to its limit", () => {
    expect(submitReviewSchema.safeParse({ ...valid, body: "x".repeat(BODY_MAX) }).success).toBe(true);
    expect(submitReviewSchema.safeParse({ ...valid, body: "x".repeat(BODY_MAX + 1) }).success).toBe(false);
    expect(submitReviewSchema.safeParse({ ...valid, authorName: "x".repeat(NAME_MAX + 1) }).success).toBe(false);
    expect(submitReviewSchema.safeParse({ ...valid, title: "x".repeat(TITLE_MAX + 1) }).success).toBe(false);
  });

  it("lets the bot fields through rather than turning them into a visible error", () => {
    // a filled honeypot must never look like a validation failure — that tells a script which field
    // caught it. The action drops those submissions silently with looksAutomated() instead.
    const parsed = submitReviewSchema.safeParse({ ...valid, [HONEYPOT_FIELD]: "http://spam.example", elapsedMs: 10 });
    expect(parsed.success).toBe(true);
    expect(looksAutomated({ honeypot: "http://spam.example", elapsedMs: 10 })).toBe(true);
  });

  it("tolerates a missing elapsedMs", () => {
    expect(submitReviewSchema.safeParse(valid).success).toBe(true);
    expect(submitReviewSchema.parse(valid).elapsedMs ?? null).toBeNull();
  });
});

describe("the moderation schemas", () => {
  it("only moves a review to a state staff can choose", () => {
    expect(moderateReviewsSchema.safeParse({ ids: ["a"], status: "PUBLISHED" }).success).toBe(true);
    expect(moderateReviewsSchema.safeParse({ ids: ["a"], status: "HIDDEN" }).success).toBe(true);
    expect(moderateReviewsSchema.safeParse({ ids: ["a"], status: "PENDING" }).success).toBe(false);
    expect(moderateReviewsSchema.safeParse({ ids: [], status: "HIDDEN" }).success).toBe(false);
  });

  it("reads a blank reply as no reply, so both columns clear together", () => {
    expect(replyReviewSchema.parse({ body: "  " }).body).toBeNull();
    expect(replyReviewSchema.parse({ body: null }).body).toBeNull();
    expect(replyReviewSchema.parse({ body: "  Thanks!  " }).body).toBe("Thanks!");
  });
});
