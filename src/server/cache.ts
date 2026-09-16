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
