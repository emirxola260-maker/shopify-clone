import "server-only";
import { cookies } from "next/headers";
import { cacheLife, cacheTag } from "next/cache";
import { db } from "@/server/db";
import { tags } from "@/server/cache";
import { unlockCookieName, unlockToken } from "@/server/modules/online-store";

/**
 * The password page. A store that isn't open yet shows it instead of every storefront page; the
 * visitor who types the password gets a cookie that lasts until the merchant changes it.
 */
export async function storefrontLock(storeId: string) {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.store(storeId));
  const store = await db.store.findUniqueOrThrow({
    where: { id: storeId },
    select: { passwordEnabled: true, storefrontPassword: true, storefrontPasswordMessage: true },
  });
  return {
    enabled: store.passwordEnabled && Boolean(store.storefrontPassword),
    message: store.storefrontPasswordMessage,
    token: unlockToken(storeId, store.storefrontPassword),
  };
}

/** True when this visitor should be sent to the password page. Stores without one stay cacheable. */
export async function isLocked(storeId: string) {
  const lock = await storefrontLock(storeId);
  if (!lock.enabled) return false;
  return (await cookies()).get(unlockCookieName(storeId))?.value !== lock.token;
}
