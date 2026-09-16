import "server-only";
import { db } from "@/server/db";
import { trackServerEvent } from "@/server/modules/analytics/record";
import { marketForRequest, resolveCartMarket } from "@/server/modules/markets";
import { marketPrice } from "@/lib/commerce/markets";
import { UserError } from "@/lib/action";

const MAX_LINE_QUANTITY = 999;

/** Stock that can be sold online: active locations that fulfil online orders (Appendix D "sellable"). */
const SELLABLE_LEVEL = { location: { isActive: true, fulfillsOnlineOrders: true } } as const;

/** A card payment may be open for this cart: keep its amount in step, or stop it (see checkout onCartChanged). */
async function cartChanged(storeId: string, cartId: string) {
  try {
    const { onCartChanged } = await import("@/server/modules/checkout");
    await onCartChanged(storeId, cartId);
  } catch (e) {
    console.error("[cart] could not update the open card payment", e);
  }
}

/** Units this cart itself holds for a card payment in progress: they are the buyer's, not "sold". */
async function ownHolds(cartId: string | null) {
  if (!cartId) return new Map<string, number>();
  const rows = await db.inventoryReservation.groupBy({ by: ["inventoryItemId"], where: { cartId, consumedAt: null, releasedAt: null }, _sum: { quantity: true } });
  return new Map(rows.map((r) => [r.inventoryItemId, r._sum.quantity ?? 0]));
}

async function stockFor(variantId: string, cartId: string | null = null) {
  const v = await db.productVariant.findUnique({
    where: { id: variantId },
    select: {
      storeId: true,
      inventoryPolicy: true,
      inventoryItemId: true,
      product: { select: { status: true, publishedAt: true, title: true } },
      inventoryItem: { select: { tracked: true, inventoryLevels: { where: SELLABLE_LEVEL, select: { available: true } } } },
    },
  });
  if (!v) return null;
  const limited = v.inventoryItem.tracked && v.inventoryPolicy === "DENY";
  const available = v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0) + ((await ownHolds(cartId)).get(v.inventoryItemId) ?? 0);
  return { ...v, limit: limited ? Math.max(available, 0) : Infinity };
}

async function assertSellable(storeId: string, variantId: string, desiredQuantity: number, cartId: string | null = null) {
  const s = await stockFor(variantId, cartId);
  if (!s || s.storeId !== storeId || s.product.status !== "ACTIVE" || !s.product.publishedAt) throw new UserError("This product is no longer available");
  if (desiredQuantity > s.limit) {
    throw new UserError(s.limit === 0 ? `${s.product.title} is sold out` : `Only ${s.limit} of ${s.product.title} available`);
  }
}

/**
 * The cart for this shopper, created if there isn't one — and always re-pointed at the market they
 * are in now. A cart lives 30 days: one made before the merchant created a market, or before the
 * buyer's country changed, would otherwise price at different rules from the catalogue it is
 * standing next to. Its shipping address wins over the request once there is one.
 */
async function ensureCart(storeId: string, cartId: string | null) {
  if (cartId) {
    // the fields the market decision needs come back with the row we are reading anyway
    const existing = await db.cart.findFirst({ where: { id: cartId, storeId, status: "ACTIVE" }, select: { id: true, marketId: true, countryCode: true, status: true } });
    if (existing) {
      await resolveCartMarket(storeId, existing);
      return existing.id;
    }
  }
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { id: true, currencyCode: true, countryCode: true } });
  const market = await marketForRequest(db, store);
  const cart = await db.cart.create({ data: { storeId, currencyCode: store.currencyCode, marketId: market.id, expiresAt: new Date(Date.now() + 30 * 86400_000) } });
  return cart.id;
}

/** Add a variant to the cart (creating the cart if needed). Returns the cart id. */
export async function addToCart(storeId: string, cartId: string | null, variantId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new UserError("Quantity must be at least 1");
  const id = await ensureCart(storeId, cartId);
  const existing = await db.cartLine.findUnique({ where: { cartId_variantId_attributesKey: { cartId: id, variantId, attributesKey: "" } } });
  const next = Math.min((existing?.quantity ?? 0) + quantity, MAX_LINE_QUANTITY);
  await assertSellable(storeId, variantId, next, id);
  if (existing) await db.cartLine.update({ where: { id: existing.id }, data: { quantity: next } });
  else await db.cartLine.create({ data: { storeId, cartId: id, variantId, quantity: next } });
  await db.cart.update({ where: { id }, data: { lastActivityAt: new Date() } });
  trackServerEvent(storeId, "ADD_TO_CART", { cartId: id, variantId, quantity });
  await cartChanged(storeId, id);
  return id;
}

export async function updateCartLine(storeId: string, cartId: string, lineId: string, quantity: number) {
  const line = await db.cartLine.findFirst({ where: { id: lineId, cartId, storeId } });
  if (!line) throw new UserError("That item is no longer in your cart");
  if (quantity <= 0) {
    await db.cartLine.delete({ where: { id: line.id } });
    trackServerEvent(storeId, "REMOVE_FROM_CART", { cartId, variantId: line.variantId, quantity: line.quantity });
  } else {
    const q = Math.min(quantity, MAX_LINE_QUANTITY);
    await assertSellable(storeId, line.variantId, q, cartId);
    await db.cartLine.update({ where: { id: line.id }, data: { quantity: q } });
  }
  await db.cart.update({ where: { id: cartId }, data: { lastActivityAt: new Date() } });
  await cartChanged(storeId, cartId);
}

export async function updateCartNote(storeId: string, cartId: string, note: string) {
  await db.cart.updateMany({ where: { id: cartId, storeId }, data: { note: note.slice(0, 5000) } });
}

export type CartView = Awaited<ReturnType<typeof getCart>>;

/**
 * Cart with live prices and availability (never cached: per shopper). Prices leave here as market
 * money — already adjusted — so the drawer, the cart page and the catalogue can never disagree.
 */
export async function getCart(storeId: string, cartId: string | null) {
  if (!cartId) return null;
  const cart = await db.cart.findFirst({
    where: { id: cartId, storeId, status: "ACTIVE" },
    include: {
      lines: {
        orderBy: { createdAt: "asc" },
        include: {
          variant: {
            include: {
              product: { select: { title: true, handle: true, status: true, publishedAt: true, vendor: true, media: { take: 1, orderBy: { position: "asc" }, include: { mediaFile: { select: { url: true, alt: true } } } } } },
              media: { include: { mediaFile: { select: { url: true } } } },
              inventoryItem: { select: { tracked: true, requiresShipping: true, weightGrams: true, inventoryLevels: { where: SELLABLE_LEVEL, select: { available: true } } } },
            },
          },
        },
      },
    },
  });
  if (!cart) return null;
  // the market this cart is in now, from the row just read rather than a second one of its own
  const market = await resolveCartMarket(storeId, cart);
  if (!market) return null;
  const holds = await ownHolds(cart.id);
  const lines = cart.lines.map((l) => {
    const v = l.variant;
    const stock = v.inventoryItem.inventoryLevels.reduce((s, x) => s + x.available, 0) + (holds.get(v.inventoryItemId) ?? 0);
    const limited = v.inventoryItem.tracked && v.inventoryPolicy === "DENY";
    const sellable = v.product.status === "ACTIVE" && Boolean(v.product.publishedAt) && (!limited || stock >= l.quantity);
    const unit = marketPrice(v.price, market.priceAdjustmentBps);
    return {
      id: l.id,
      variantId: v.id,
      quantity: l.quantity,
      productTitle: v.product.title,
      productHandle: v.product.handle,
      vendor: v.product.vendor,
      variantTitle: v.title === "Default Title" ? null : v.title,
      imageUrl: v.media?.mediaFile.url ?? v.product.media[0]?.mediaFile.url ?? null,
      unitPrice: unit,
      compareAtPrice: v.compareAtPrice && v.compareAtPrice > v.price ? marketPrice(v.compareAtPrice, market.priceAdjustmentBps) : null,
      lineTotal: unit * l.quantity,
      maxQuantity: limited ? Math.max(stock, 0) : MAX_LINE_QUANTITY,
      sellable,
      requiresShipping: v.inventoryItem.requiresShipping,
      weightGrams: v.inventoryItem.weightGrams,
    };
  });
  return {
    id: cart.id,
    currencyCode: cart.currencyCode,
    market,
    note: cart.note,
    lines,
    itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal: lines.reduce((s, l) => s + l.lineTotal, 0),
  };
}
