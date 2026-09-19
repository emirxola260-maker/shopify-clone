import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { tags } from "@/server/cache";
import { publishedReviewsFor, reviewSummaryFor, type PublishedReview, type ReviewSummary } from "@/server/modules/reviews";

/**
 * What the storefront reads about reviews, cached like everything else a product page draws.
 *
 * A separate file rather than an edit to queries.ts, the same way src/server/storefront/market.ts
 * is: the reviews service owns the queries, these two only put "use cache" and the tag round them.
 * **One tag on each read, and it is the product's.** Both of these answer about a single product, so
 * the product's own review tag is the whole of what has to expire when one of its reviews changes;
 * `tags.reviews(storeId)` used to ride along on both, which meant publishing one review expired the
 * cached summary of every other product in the store for nothing — no read was ever store-wide.
 * Neither is the product catalogue tag: publishing a review must not make every collection page
 * recompute either.
 *
 * The rule that keeps this honest: a read tagged here must be a tag `invalidateReviews`
 * (src/server/modules/reviews/index.ts) fires, and tests/unit/reviews-cache-tag.test.ts fails if a
 * read is ever tagged with the reserved store-wide key again.
 *
 * Nothing here touches cookies() or headers(), so a product page stays as static as it is today.
 */

export async function getProductReviews(storeId: string, productId: string, limit: number): Promise<PublishedReview[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.productReviews(productId));
  return publishedReviewsFor(storeId, productId, limit);
}

export async function getProductReviewSummary(storeId: string, productId: string): Promise<ReviewSummary> {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.productReviews(productId));
  return reviewSummaryFor(storeId, productId);
}
