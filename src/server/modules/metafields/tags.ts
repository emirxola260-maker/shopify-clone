import "server-only";
import type { OwnerType } from "@/lib/metafields/owners";

/** Cache tags for storefront metafield reads ('use cache' + cacheTag); writes expire them with invalidate(). */
export const definitionsTag = (storeId: string) => `store:${storeId}:metafield-definitions`;
export const ownerMetafieldsTag = (storeId: string, ownerType: OwnerType, ownerId: string) => `store:${storeId}:metafields:${ownerType}:${ownerId}`;
export const metaobjectsTag = (storeId: string) => `store:${storeId}:metaobjects`;
