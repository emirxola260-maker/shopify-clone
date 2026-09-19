import "server-only";
import { revalidateTag, updateTag } from "next/cache";

/** Cache tags shared by storefront reads ('use cache' + cacheTag) and admin writes. */
export const tags = {
  store: (storeId: string) => `store:${storeId}`,
  products: (storeId: string) => `store:${storeId}:products`,
  product: (productId: string) => `product:${productId}`,
  collections: (storeId: string) => `store:${storeId}:collections`,
  collection: (collectionId: string) => `collection:${collectionId}`,
  menus: (storeId: string) => `store:${storeId}:menus`,
  theme: (storeId: string) => `store:${storeId}:theme`,
  policies: (storeId: string) => `store:${storeId}:policies`,
  pages: (storeId: string) => `store:${storeId}:pages`,
  blogs: (storeId: string) => `store:${storeId}:blogs`,
  redirects: (storeId: string) => `store:${storeId}:redirects`,
  markets: (storeId: string) => `store:${storeId}:markets`,
  /**
   * Reviews are their own tags, deliberately not folded into product()/products(): publishing one
   * review would otherwise expire the whole product catalogue read. `productReviews` is the one in
   * service — the product page a review is on, which is the only thing any cached read is about, and
   * what moderating a review expires.
   *
   * `reviews` is **reserved and passed to no `cacheTag`**: the name a store-wide review list would
   * cache under, kept for the day one exists, in the same spirit as the reserved `JobType` values
   * Phase 6 kept with no handler. It used to be fired by `invalidateReviews` and carried by both
   * storefront reads, which made publishing one review expire the cached review summary of every
   * product in the store — a cost with no reader behind it. tests/unit/reviews-cache-tag.test.ts
   * holds the reservation: put this on a read and the write that expires it has to come back too.
   *
   * (Campaigns need no tag at all: nothing under src/app/(platform) reads a campaign through
   * "use cache", so a campaign write invalidates nothing.)
   */
  reviews: (storeId: string) => `store:${storeId}:reviews`,
  productReviews: (productId: string) => `product-reviews:${productId}`,
};

/**
 * Expire tags after a write. Inside a Server Action, updateTag gives read-your-own-writes;
 * elsewhere (route handlers, jobs) fall back to stale-while-revalidate. Outside a Next
 * request (seed scripts, tests) there is nothing to invalidate.
 */
export function invalidate(...tagList: string[]) {
  for (const tag of tagList) {
    try {
      updateTag(tag);
    } catch {
      try {
        revalidateTag(tag, "max");
      } catch {
        // not running inside Next (seed/test); nothing cached to expire
      }
    }
  }
}
