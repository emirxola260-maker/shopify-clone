import "server-only";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";

/**
 * A read-only sellability check for a whole basket, so POST /cart can refuse before it creates
 * anything. addToCart is one call per line and throws halfway through, which over HTTP would leave
 * a cart the client was never told the id of — and a retry would then double the lines that did go in.
 *
 * It mirrors assertSellable in src/server/modules/cart/index.ts, which is private to that module:
 * the product must be active and published, and a tracked DENY variant may not be oversold. Cart
 * writes still go through addToCart, so this only ever decides whether to start at all.
 */

/** Stock that can be sold online: active locations that fulfil online orders (Appendix D "sellable"). */
const SELLABLE_LEVEL = { location: { isActive: true, fulfillsOnlineOrders: true } } as const;

export type RequestedLine = { variantId: string; quantity: number };

export async function assertLinesSellable(storeId: string, lines: readonly RequestedLine[]): Promise<void> {
  // the same variant twice is one basket line: judge the total, as addToCart would
  const wanted = new Map<string, number>();
  for (const line of lines) wanted.set(line.variantId, (wanted.get(line.variantId) ?? 0) + line.quantity);

  const variants = await db.productVariant.findMany({
    where: { id: { in: [...wanted.keys()] } },
    select: {
      id: true,
      storeId: true,
      inventoryPolicy: true,
      product: { select: { status: true, publishedAt: true, title: true } },
      inventoryItem: { select: { tracked: true, inventoryLevels: { where: SELLABLE_LEVEL, select: { available: true } } } },
    },
  });
  const byId = new Map(variants.map((v) => [v.id, v]));

  for (const [variantId, quantity] of wanted) {
    const v = byId.get(variantId);
    if (!v || v.storeId !== storeId || v.product.status !== "ACTIVE" || !v.product.publishedAt) throw new UserError("This product is no longer available");
    if (!v.inventoryItem.tracked || v.inventoryPolicy !== "DENY") continue;
    const available = v.inventoryItem.inventoryLevels.reduce((sum, l) => sum + l.available, 0);
    if (quantity > available) throw new UserError(available <= 0 ? `${v.product.title} is sold out` : `Only ${available} of ${v.product.title} available`);
  }
}
