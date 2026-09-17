import { getProductReviews, getProductReviewSummary } from "@/server/storefront/reviews";
import { ReviewForm } from "@/storefront/components/review-form";
import { settingValue, type SectionSchema } from "@/storefront/theme/types";
import { RATINGS, ratingBreakdown, ratingLabel, reviewCountLabel, starFill, type StarFill } from "@/lib/commerce/reviews";
import type { SectionDefinition, SectionProps } from "./types";

/**
 * The `product-reviews` theme section: what a product page shows about what people thought of it.
 *
 * Three pieces — the summary, the published reviews, and the form — and a store can turn the last
 * two settings off without turning the section off. Both reads are cached and tagged (see
 * src/server/storefront/reviews.ts), so this section is as static as the rest of the product page
 * and publishing a review is what expires it. Nothing here reads cookies or headers, which is also
 * why a signed-in visitor's name is not pre-filled: who wrote a review is settled in the action,
 * from the session, where it cannot be typed.
 */

const reviewsSchema: SectionSchema = {
  type: "product-reviews",
  name: "Product reviews",
  enabledOn: ["PRODUCT"],
  settings: [
    { id: "heading", type: "text", label: "Heading", default: "Customer reviews" },
    { id: "reviews_to_show", type: "range", label: "Reviews to show", min: 3, max: 20, step: 1, default: 5 },
    { id: "show_breakdown", type: "checkbox", label: "Show the rating breakdown", default: true },
    { id: "show_form", type: "checkbox", label: "Let visitors write a review", default: true },
  ],
};

const dateLabel = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);

/**
 * One star, drawn as an SVG so half a star is possible without a second icon.
 *
 * The half-filled one paints itself with a gradient the section defines once, by id: a page draws
 * a star per rating per review, and repeating the same `id` in every one of them would be invalid
 * markup (`url(#…)` resolves to whichever came first). `halfFillId` is derived from the section
 * instance, so two reviews sections on one page still name two different gradients.
 */
function Star({ fill, halfFillId }: { fill: StarFill; halfFillId: string }) {
  return (
    <svg viewBox="0 0 20 20" className="size-4 shrink-0" aria-hidden focusable="false">
      <path
        d="M10 1.6l2.47 5.01 5.53.8-4 3.9.94 5.5L10 14.2l-4.94 2.6.94-5.5-4-3.9 5.53-.8z"
        fill={fill === "full" ? "currentColor" : fill === "half" ? `url(#${halfFillId})` : "transparent"}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The star row. Its accessible name says the number, so a screen reader never counts shapes. */
function Stars({ average, count, halfFillId }: { average: number | null; count: number; halfFillId: string }) {
  return (
    <span role="img" aria-label={ratingLabel(average, count)} className="inline-flex items-center gap-0.5 text-[var(--sf-accent)]">
      {RATINGS.map((position) => (
        <Star key={position} fill={starFill(average, position)} halfFillId={halfFillId} />
      ))}
    </span>
  );
}

/**
 * The one definition of the half-star gradient every Star on this section points at. It names the
 * accent colour rather than `currentColor`, because it is defined out here rather than inside the
 * star that uses it, and `currentColor` would resolve against this element's own colour.
 */
function HalfStarGradient({ id }: { id: string }) {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden focusable="false">
      <defs>
        <linearGradient id={id}>
          <stop offset="50%" stopColor="var(--sf-accent)" />
          <stop offset="50%" stopColor="transparent" />
        </linearGradient>
      </defs>
    </svg>
  );
}

async function ProductReviews({ id, section, ctx }: SectionProps) {
  const product = ctx.page.product;
  if (!product) return null;
  const limit = Number(settingValue(reviewsSchema.settings, section.settings, "reviews_to_show"));
  const showBreakdown = settingValue(reviewsSchema.settings, section.settings, "show_breakdown") !== false;
  const showForm = settingValue(reviewsSchema.settings, section.settings, "show_form") !== false;
  const heading = String(settingValue(reviewsSchema.settings, section.settings, "heading") ?? "Customer reviews");

  // both ids are per section instance: two reviews sections on one page must not share either
  const halfFillId = `sf-star-half-${id}`;
  const headingId = `product-reviews-heading-${id}`;

  const [summary, reviews] = await Promise.all([getProductReviewSummary(ctx.sf.store.id, product.id), getProductReviews(ctx.sf.store.id, product.id, limit)]);

  return (
    <section className="mx-auto max-w-[var(--sf-page-width)] px-5 py-16" data-product-reviews aria-labelledby={headingId}>
      <HalfStarGradient id={halfFillId} />
      <h2 id={headingId} className="sf-heading mb-6 text-[calc(1.75rem*var(--sf-heading-scale))]">
        {heading}
      </h2>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <Stars average={summary.average} count={summary.count} halfFillId={halfFillId} />
            {summary.count > 0 ? (
              <p className="text-sm">
                <span data-review-average className="font-medium">
                  {summary.average?.toFixed(1)}
                </span>{" "}
                out of 5 · <span data-review-count>{reviewCountLabel(summary.count)}</span>
              </p>
            ) : (
              <p className="text-sm opacity-70">No reviews yet. Be the first to write one.</p>
            )}
          </div>

          {showBreakdown && summary.count > 0 && (
            <ul className="space-y-1.5">
              {ratingBreakdown(summary.counts).map((row) => (
                <li key={row.rating} className="flex items-center gap-3 text-sm">
                  <span className="w-12 shrink-0 tabular-nums opacity-80">{row.rating} star</span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--sf-text)_12%,transparent)]">
                    <span className="block h-full rounded-full bg-[var(--sf-accent)]" style={{ width: `${row.percent}%` }} />
                  </span>
                  <span className="w-8 shrink-0 text-right tabular-nums opacity-70">{row.count}</span>
                </li>
              ))}
            </ul>
          )}

          {reviews.length > 0 && (
            <ul className="space-y-6">
              {reviews.map((review) => (
                <li key={review.id} data-review className="border-t border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] pt-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Stars average={review.rating} count={1} halfFillId={halfFillId} />
                    <span className="text-sm font-medium">{review.authorName}</span>
                    {review.verifiedPurchase && (
                      <span className="rounded-full bg-[color-mix(in_srgb,var(--sf-accent)_14%,transparent)] px-2 py-0.5 text-xs">Verified purchase</span>
                    )}
                    <span className="text-xs opacity-60">{dateLabel(review.publishedAt ?? review.createdAt)}</span>
                  </div>
                  {review.title && <p className="mt-2 font-medium">{review.title}</p>}
                  <p className="mt-1 text-sm leading-relaxed whitespace-pre-line opacity-90">{review.body}</p>
                  {review.reply && (
                    <div data-review-reply className="mt-3 border-l-2 border-[color-mix(in_srgb,var(--sf-text)_20%,transparent)] pl-3">
                      <p className="text-xs font-medium opacity-70">{ctx.sf.store.name} replied</p>
                      <p className="mt-1 text-sm leading-relaxed whitespace-pre-line opacity-90">{review.reply.body}</p>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {showForm && (
          <div className="space-y-4">
            <h3 className="sf-heading text-[calc(1.15rem*var(--sf-heading-scale))]">Write a review</h3>
            <ReviewForm storeId={ctx.sf.store.id} productId={product.id} />
          </div>
        )}
      </div>
    </section>
  );
}

export const reviewSections: Record<string, SectionDefinition> = {
  "product-reviews": { schema: reviewsSchema, Component: ProductReviews },
};
