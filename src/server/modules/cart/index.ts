import "server-only";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";

const MAX_LINE_QUANTITY = 999;

async function stockFor(variantId: string) {
  const v = await db.productVariant.findUnique({
    where: { id: variantId },
    select: {
      storeId: true,
      inventoryPolicy: true,
      product: { select: { status: true, publishedAt: true, title: true } },
      inventoryItem: { select: { tracked: true, inventoryLevels: { select: { available: true } } } },
    },
  });
  if (!v) return null;
  const limited = v.inventoryItem.tracked && v.inventoryPolicy === "DENY";
  const available = v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0);
  return { ...v, limit: limited ? Math.max(available, 0) : Infinity };
}

async function assertSellable(storeId: string, variantId: string, desiredQuantity: number) {
  const s = await stockFor(variantId);
  if (!s || s.storeId !== storeId || s.product.status !== "ACTIVE" || !s.product.publishedAt) throw new UserError("This product is no longer available");
  if (desiredQuantity > s.limit) {
    throw new UserError(s.limit === 0 ? `${s.product.title} is sold out` : `Only ${s.limit} of ${s.product.title} available`);
  }
}

async function ensureCart(storeId: string, cartId: string | null) {
  if (cartId) {
    const cart = await db.cart.findFirst({ where: { id: cartId, storeId, status: "ACTIVE" }, select: { id: true } });
    if (cart) return cart.id;
  }
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true } });
  const cart = await db.cart.create({ data: { storeId, currencyCode: store.currencyCode, expiresAt: new Date(Date.now() + 30 * 86400_000) } });
  return cart.id;
}

/** Add a variant to the cart (creating the cart if needed). Returns the cart id. */
export async function addToCart(storeId: string, cartId: string | null, variantId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new UserError("Quantity must be at least 1");
  const id = await ensureCart(storeId, cartId);
  const existing = await db.cartLine.findUnique({ where: { cartId_variantId_attributesKey: { cartId: id, variantId, attributesKey: "" } } });
  const next = Math.min((existing?.quantity ?? 0) + quantity, MAX_LINE_QUANTITY);
  await assertSellable(storeId, variantId, next);
  if (existing) await db.cartLine.update({ where: { id: existing.id }, data: { quantity: next } });
  else await db.cartLine.create({ data: { storeId, cartId: id, variantId, quantity: next } });
  await db.cart.update({ where: { id }, data: { lastActivityAt: new Date() } });
  return id;
}

export async function updateCartLine(storeId: string, cartId: string, lineId: string, quantity: number) {
  const line = await db.cartLine.findFirst({ where: { id: lineId, cartId, storeId } });
  if (!line) throw new UserError("That item is no longer in your cart");
  if (quantity <= 0) {
    await db.cartLine.delete({ where: { id: line.id } });
  } else {
    const q = Math.min(quantity, MAX_LINE_QUANTITY);
    await assertSellable(storeId, line.variantId, q);
    await db.cartLine.update({ where: { id: line.id }, data: { quantity: q } });
  }
  await db.cart.update({ where: { id: cartId }, data: { lastActivityAt: new Date() } });
}

export async function updateCartNote(storeId: string, cartId: string, note: string) {
  await db.cart.updateMany({ where: { id: cartId, storeId }, data: { note: note.slice(0, 5000) } });
}

export type CartView = Awaited<ReturnType<typeof getCart>>;

/** Cart with live prices and availability (never cached: per shopper). */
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
              inventoryItem: { select: { tracked: true, requiresShipping: true, weightGrams: true, inventoryLevels: { select: { available: true } } } },
            },
          },
        },
      },
    },
  });
  if (!cart) return null;
  const lines = cart.lines.map((l) => {
    const v = l.variant;
    const stock = v.inventoryItem.inventoryLevels.reduce((s, x) => s + x.available, 0);
    const limited = v.inventoryItem.tracked && v.inventoryPolicy === "DENY";
    const sellable = v.product.status === "ACTIVE" && Boolean(v.product.publishedAt) && (!limited || stock >= l.quantity);
    return {
      id: l.id,
      variantId: v.id,
      quantity: l.quantity,
      productTitle: v.product.title,
      productHandle: v.product.handle,
      vendor: v.product.vendor,
      variantTitle: v.title === "Default Title" ? null : v.title,
      imageUrl: v.media?.mediaFile.url ?? v.product.media[0]?.mediaFile.url ?? null,
      unitPrice: v.price,
      compareAtPrice: v.compareAtPrice && v.compareAtPrice > v.price ? v.compareAtPrice : null,
      lineTotal: v.price * l.quantity,
      maxQuantity: limited ? Math.max(stock, 0) : MAX_LINE_QUANTITY,
      sellable,
      requiresShipping: v.inventoryItem.requiresShipping,
      weightGrams: v.inventoryItem.weightGrams,
    };
  });
  return {
    id: cart.id,
    currencyCode: cart.currencyCode,
    note: cart.note,
    lines,
    itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal: lines.reduce((s, l) => s + l.lineTotal, 0),
  };
}
