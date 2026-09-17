/**
 * Product reviews — docs/PLAN.md Appendix S.
 *
 * The pure half of the feature: the vocabulary both sides of the wire share and the derivations
 * the storefront star row and the admin list are drawn from. No I/O, no clock, no Prisma types
 * and nothing server-only — the storefront form and the admin row are client components and
 * import straight from here, the same rule src/lib/commerce/returns.ts follows.
 */

// ---------------------------------------------------------------------------
// Vocabulary (string unions mirroring prisma/schema.prisma)
// ---------------------------------------------------------------------------

export const REVIEW_STATUSES = ["PENDING", "PUBLISHED", "HIDDEN"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const REVIEW_STATUS_LABELS: Readonly<Record<ReviewStatus, string>> = {
  PENDING: "Pending",
  PUBLISHED: "Published",
  HIDDEN: "Hidden",
};

export function reviewStatusLabel(status: string): string {
  return REVIEW_STATUS_LABELS[status as ReviewStatus] ?? status;
}

export const RATINGS = [1, 2, 3, 4, 5] as const;
export type Rating = (typeof RATINGS)[number];

/** What each star means, in the words the form's radio labels use. */
export const RATING_LABELS: Readonly<Record<Rating, string>> = {
  1: "Poor",
  2: "Not great",
  3: "Fine",
  4: "Good",
  5: "Excellent",
};

/** The theme section that shows reviews. A store that has not added it neither shows nor collects them. */
export const REVIEW_SECTION_TYPE = "product-reviews";

// ---------------------------------------------------------------------------
// Field limits, shared by the form's maxLength and the schema's .max()
// ---------------------------------------------------------------------------

export const NAME_MAX = 60;
export const TITLE_MAX = 120;
export const BODY_MAX = 2000;
export const REPLY_MAX = 1000;

/**
 * The input a bot fills and a person never sees. Named after something an autofiller wants to type
 * into, hidden from sight *and* from screen readers, and never read back for anything but the check.
 */
export const HONEYPOT_FIELD = "website";

/**
 * How long the form must have been on screen before a submission is believed. Reading a product
 * page and writing a sentence about it takes seconds; a script that posts the form the instant it
 * parses it takes none. Deliberately short — it is a filter on scripts, not on fast typists.
 */
export const MIN_DWELL_MS = 1_500;

/**
 * Submissions a minute from one hashed address anywhere on the deployment, and from one store.
 * Both windows are the review form's own (see src/storefront/review-actions.ts): they are never the
 * API's `anon:` key, which /api/storefront/search already spends at 600 a minute.
 *
 * The address window deliberately names no store. The form posts the store id, and a window keyed
 * on a value the caller chose is one the caller can step out of by changing it.
 */
export const REVIEWS_PER_ADDRESS_PER_MINUTE = 5;
export const REVIEWS_PER_STORE_PER_MINUTE = 60;

/** A submission that fails either check is dropped silently, so a bot learns nothing from the answer. */
export function looksAutomated(input: { honeypot?: string | null; elapsedMs?: number | null }): boolean {
  if ((input.honeypot ?? "").trim() !== "") return true;
  // a missing elapsedMs is a browser that never ran our script (or a very old one): not proof of a bot
  return typeof input.elapsedMs === "number" && input.elapsedMs < MIN_DWELL_MS;
}

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

/**
 * The average of `count` ratings summing to `sum`, to one decimal — the number the star row, the
 * "4.3 out of 5" label and the JSON-LD `ratingValue` all read. Null when nothing is published: a
 * store with no reviews has no rating, and 0 would be the worst one.
 */
export function averageRating(sum: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.round((sum / count) * 10) / 10;
}

export type RatingCounts = Readonly<Record<Rating, number>>;

export const EMPTY_RATING_COUNTS: RatingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };

/** Total reviews behind a set of per-star counts. */
export function totalRatings(counts: RatingCounts): number {
  return RATINGS.reduce((s, r) => s + (counts[r] || 0), 0);
}

/** The sum of every rating behind the counts, so `averageRating` can be derived from one groupBy. */
export function ratingSum(counts: RatingCounts): number {
  return RATINGS.reduce((s, r) => s + r * (counts[r] || 0), 0);
}

/**
 * The 5→1 bars: each star's share of the reviews, as a whole percentage. The largest remainder gets
 * the rounding slack so the bars add up to 100 and the widest bar is never visibly short — three
 * reviews at 33.33% each would otherwise draw 99.
 */
export function ratingBreakdown(counts: RatingCounts): { rating: Rating; count: number; percent: number }[] {
  const total = totalRatings(counts);
  const rows = [...RATINGS].reverse().map((rating) => ({ rating, count: counts[rating] || 0, percent: 0 }));
  if (total === 0) return rows;
  const exact = rows.map((r) => (r.count / total) * 100);
  const floors = exact.map((v) => Math.floor(v));
  let slack = 100 - floors.reduce((s, v) => s + v, 0);
  // hand the leftover points to the largest fractions first
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
    .map((x) => x.i);
  const percents = [...floors];
  for (const i of order) {
    if (slack <= 0) break;
    percents[i] += 1;
    slack -= 1;
  }
  return rows.map((r, i) => ({ ...r, percent: percents[i] }));
}

export type StarFill = "full" | "half" | "empty";

/**
 * How the `position`-th star (1–5) is drawn for an average. A star is half-filled once the average
 * reaches its middle: 4.3 is four full stars and an empty fifth, 4.5 is four and a half.
 */
export function starFill(average: number | null, position: Rating | number): StarFill {
  const value = average ?? 0;
  if (value >= position) return "full";
  if (value >= position - 0.5) return "half";
  return "empty";
}

/** "Rated 4.3 out of 5" — the accessible name of the star row, and of nothing else. */
export function ratingLabel(average: number | null, count: number): string {
  if (average === null || count === 0) return "No reviews yet";
  return `Rated ${average.toFixed(1)} out of 5`;
}

export function reviewCountLabel(count: number): string {
  return count === 1 ? "1 review" : `${count} reviews`;
}

// ---------------------------------------------------------------------------
// The theme gate
// ---------------------------------------------------------------------------

/** The shape of a stored template, as much of it as these two questions need. */
type TemplateSection = { type?: string; disabled?: boolean; settings?: Record<string, unknown> } | undefined;
type TemplateLike = { sections?: Record<string, TemplateSection>; order?: string[] } | null | undefined;

/**
 * The reviews section a visitor would actually see, or null.
 *
 * A section that exists but is switched off in the theme editor counts as absent, because that is
 * what the visitor sees, and so does one the template's order leaves out.
 */
function visibleReviewsSection(template: TemplateLike): TemplateSection {
  if (!template?.sections) return undefined;
  const ids = template.order?.length ? template.order : Object.keys(template.sections);
  for (const id of ids) {
    const section = template.sections[id];
    if (section?.type === REVIEW_SECTION_TYPE && !section.disabled) return section;
  }
  return undefined;
}

/**
 * Does this template draw reviews at all?
 *
 * The product page reads it before advertising an `aggregateRating` to Google, so the rating we
 * claim is one the page really shows.
 */
export function templateShowsReviews(template: TemplateLike): boolean {
  return visibleReviewsSection(template) !== undefined;
}

/**
 * Does this template offer the form?
 *
 * The submit action reads it, so what it accepts is what the page invites: a store that has not
 * added the section does not get a moderation queue full of reviews, and neither does one whose
 * merchant left the section on but unticked "Let visitors write a review" — the setting the section
 * itself honours. Absent means the default, which is on.
 */
export function templateTakesReviews(template: TemplateLike): boolean {
  const section = visibleReviewsSection(template);
  return section !== undefined && section.settings?.show_form !== false;
}
