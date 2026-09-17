import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { tags } from "@/server/cache";
import { publishedReviewsFor, reviewSummaryFor, type PublishedReview, type ReviewSummary } from "@/server/modules/reviews";

/**
 * What the storefront reads about reviews, cached like everything else a product page draws.
 *
 * A separate file rather than an edit to queries.ts, the same way src/server/storefront/market.ts
 * is: the reviews service owns the queries, these two only put "use cache" and the tags round them.
 * Two tags on each read — the store's reviews and this product's — because moderating one review
 * has to expire both the product page it is on and any list of the store's reviews, and neither is
 * the product catalogue tag: publishing a review must not make every collection page recompute.
 *
 * Nothing here touches cookies() or headers(), so a product page stays as static as it is today.
 */

export async function getProductReviews(storeId: string, productId: string, limit: number): Promise<PublishedReview[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.reviews(storeId), tags.productReviews(productId));
  return publishedReviewsFor(storeId, productId, limit);
}

export async function getProductReviewSummary(storeId: string, productId: string): Promise<ReviewSummary> {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.reviews(storeId), tags.productReviews(productId));
  return reviewSummaryFor(storeId, productId);
}
