import "server-only";
import { cookies } from "next/headers";
import { db } from "@/server/db";
import { ANALYTICS_COOKIES, isAnalyticsId } from "@/lib/analytics/page-events";
import type { ServerEventType } from "@/lib/analytics/events";

/**
 * Cart and checkout events, recorded by the server so they can't be faked from a page: the visitor
 * and session come from the first-party cookies the beacon set. Recording never fails the action
 * that triggered it and never blocks it for long — a missing session (a shopper with cookies off,
 * or a server-side call outside a request) simply records nothing.
 */
export async function recordServerEvent(
  storeId: string,
  type: ServerEventType,
  data: { cartId?: string | null; orderId?: string | null; productId?: string | null; variantId?: string | null; quantity?: number | null; value?: number | null; currencyCode?: string | null } = {},
) {
  try {
    const jar = await cookies();
    const visitorId = jar.get(ANALYTICS_COOKIES.visitor)?.value;
    const sessionId = jar.get(ANALYTICS_COOKIES.session)?.value;
    if (!isAnalyticsId(visitorId) || !isAnalyticsId(sessionId)) return;
    await db.storefrontEvent.create({
      data: {
        storeId,
        type,
        visitorId,
        sessionId,
        cartId: data.cartId ?? null,
        orderId: data.orderId ?? null,
        productId: data.productId ?? null,
        variantId: data.variantId ?? null,
        quantity: data.quantity ?? null,
        value: data.value ?? null,
        currencyCode: data.currencyCode ?? null,
      },
    });
  } catch {
    // analytics must never break a checkout
  }
}

/** Fire-and-forget version for call sites that must not wait for the write. */
export function trackServerEvent(...args: Parameters<typeof recordServerEvent>) {
  void recordServerEvent(...args).catch(() => {});
}
