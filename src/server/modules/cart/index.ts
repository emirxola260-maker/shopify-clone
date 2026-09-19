import "server-only";
import { db } from "@/server/db";
import { trackServerEvent } from "@/server/modules/analytics/record";
import { marketForRequest, resolveCartMarket } from "@/server/modules/markets";
import { marketPrice } from "@/lib/commerce/markets";
import { UserError } from "@/lib/action";
import { releaseCartReservations } from "@/server/modules/inventory/reservations";
import { releaseCartGiftCardHolds } from "@/server/modules/gift-cards";
import { lineAttributesKey, normalizeLineAttributes, type LineAttribute } from "./attributes";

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
      product: { select: { status: true, publishedAt: true, title: true, isGiftCard: true } },
      inventoryItem: { select: { tracked: true, inventoryLevels: { where: SELLABLE_LEVEL, select: { available: true } } } },
    },
  });
  if (!v) return null;
  const limited = v.inventoryItem.tracked && v.inventoryPolicy === "DENY";
  const available = v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0) + ((await ownHolds(cartId)).get(v.inventoryItemId) ?? 0);
  return { ...v, limit: limited ? Math.max(available, 0) : Infinity };
}

type SellableOptions = { wantsAttributes?: boolean; excludeLineId?: string | null };

/**
 * The most this one line may hold, as a number rather than a refusal.
 *
 * `wantsAttributes` asks whether the caller is putting the buyer's own words on the line, which
 * only a gift card product takes. The storefront enforces that by offering the fields nowhere else;
 * this is the same rule for the callers that are not a form — the Storefront HTTP API's two cart
 * routes and any future one.
 *
 * `excludeLineId` is the line being written, and the rest of the cart is counted against the same
 * stock. Attributes are what made that necessary: they split one variant across several lines, and
 * a check that judged each line alone would let two lines of five sell ten of five. Before them the
 * `(cartId, variantId, attributesKey)` unique meant one line per variant per cart, so the per-line
 * check *was* the whole-cart check — for every line with no attributes it still is, and the sum is
 * only asked for when the variant is limited, so a gift card (never tracked) never pays for it.
 *
 * A product that may not be sold at all is still a throw: there is no quantity of it that would do.
 * `limit` and `title` come back so the caller that wants a refusal can word one.
 */
async function sellableCeiling(storeId: string, variantId: string, cartId: string | null, { wantsAttributes = false, excludeLineId = null }: SellableOptions = {}) {
  const s = await stockFor(variantId, cartId);
  if (!s || s.storeId !== storeId || s.product.status !== "ACTIVE" || !s.product.publishedAt) throw new UserError("This product is no longer available");
  if (wantsAttributes && !s.product.isGiftCard) throw new UserError("This product can't be sent to someone else");
  if (s.limit === Infinity) return { ceiling: Infinity, limit: s.limit, title: s.product.title };
  const others = cartId
    ? ((
        await db.cartLine.aggregate({ where: { cartId, variantId, ...(excludeLineId ? { id: { not: excludeLineId } } : {}) }, _sum: { quantity: true } })
      )._sum.quantity ?? 0)
    : 0;
  return { ceiling: s.limit - others, limit: s.limit, title: s.product.title };
}

/** Prove a line may hold this many units. */
async function assertSellable(storeId: string, variantId: string, desiredQuantity: number, cartId: string | null = null, opts: SellableOptions = {}) {
  const { ceiling, limit, title } = await sellableCeiling(storeId, variantId, cartId, opts);
  if (desiredQuantity <= ceiling) return;
  throw new UserError(limit === 0 ? `${title} is sold out` : `Only ${limit} of ${title} available`);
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

/**
 * Add a variant to the cart (creating the cart if needed). Returns the cart id.
 *
 * `attributes` are the buyer's own words on this one line — today only a gift card's recipient. They
 * decide the line's identity through `attributesKey`: the same variant added for two people is two
 * lines, and adding it twice for the same person is one line of two, exactly as a plain repeat add
 * has always been. A caller that passes none keeps the `""` key every existing line has.
 */
export async function addToCart(storeId: string, cartId: string | null, variantId: string, quantity: number, attributes: LineAttribute[] = []) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new UserError("Quantity must be at least 1");
  const id = await ensureCart(storeId, cartId);
  const clean = normalizeLineAttributes(attributes);
  const attributesKey = lineAttributesKey(clean);
  const existing = await db.cartLine.findUnique({ where: { cartId_variantId_attributesKey: { cartId: id, variantId, attributesKey } } });
  const next = Math.min((existing?.quantity ?? 0) + quantity, MAX_LINE_QUANTITY);
  await assertSellable(storeId, variantId, next, id, { wantsAttributes: clean.length > 0, excludeLineId: existing?.id ?? null });
  if (existing) await db.cartLine.update({ where: { id: existing.id }, data: { quantity: next } });
  else await db.cartLine.create({ data: { storeId, cartId: id, variantId, quantity: next, attributes: clean, attributesKey } });
  await db.cart.update({ where: { id }, data: { lastActivityAt: new Date() } });
  trackServerEvent(storeId, "ADD_TO_CART", { cartId: id, variantId, quantity });
  await cartChanged(storeId, id);
  return id;
}

/**
 * Fold the customer's most recent other open cart into the one this browser is holding, and mark
 * the one it came from MERGED. Returns null when there is nothing to fold.
 *
 * The cart cookie is `cart_{storeId}` — per browser, per store — so a shopper who signs in on a
 * second device sees an empty cart next to an account that has one. The cookie cart always wins:
 * it is the cart the person is looking at. Only `CartLine` rows move; discount codes, gift cards,
 * the chosen delivery and the addresses stay with the cart they were entered on. `MERGED` is what
 * makes a second login a no-op — the loser is no longer ACTIVE, so it can never be found again.
 *
 * **The order is the interesting part.** The losing cart gives its stock and its gift card money
 * back *before* its lines are folded, because `Cart.customerId` is written by the checkout page
 * (`syncCheckoutCustomer`) and nowhere else, so a cart that can be found here has almost certainly
 * reached checkout and is holding the very units the fold is about to ask for. Checking first would
 * drop the line and release the stock a moment later. It is only spent — unlinked, MERGED, its
 * intent id cleared — *after* the fold, and each line it gives up is deleted as it goes: a fold that
 * stops part-way therefore leaves an ACTIVE cart still holding everything that did not make it
 * across, still the cart the other browser's cookie points at, and still findable by the next login.
 *
 * **A cart whose payment moved on is not a loser at all.** `settleCartPayment` cancels the open card
 * payment and says whether it could; when it could not (`processing`, `succeeded`,
 * `requires_capture`) the reservation and gift card hold belong to the order that payment's webhook
 * is about to place, so this returns null and touches nothing. Releasing them there would let
 * `placeOrder` spend the gift card twice and route a paid order's lines from stock somebody else may
 * have taken.
 *
 * **Not atomic, and knowingly so.** `assertSellable`/`sellableCeiling` read through the module-level
 * `db` client, not a transaction, so between the check and the write another buyer can take the last
 * unit — exactly the property `addToCart` has always had. A merge can therefore oversell by a race,
 * never by arithmetic, and the checkout's own reservation (which does lock the stock rows) is where
 * that is caught. A line that cannot be sold at all is dropped rather than failing the login: the
 * person signed in successfully, and an item they can no longer buy is not a reason to say otherwise.
 */
export async function mergeCartsForCustomer(storeId: string, cookieCartId: string, customerId: string) {
  const winner = await db.cart.findFirst({ where: { id: cookieCartId, storeId, status: "ACTIVE" }, select: { id: true } });
  if (!winner) return null;
  const loser = await db.cart.findFirst({
    // `@@index([storeId, status, lastActivityAt])` serves this. The `draftOrderId` clause is
    // forward-looking and covered by no test: nothing writes `Cart.draftOrderId` in the tree today,
    // and it is here so that the first thing that does cannot have a merchant's draft-order cart
    // swallowed by a shopper's login.
    where: { storeId, customerId, status: "ACTIVE", id: { not: winner.id }, draftOrderId: null },
    orderBy: { lastActivityAt: "desc" },
    select: { id: true, lines: { orderBy: { createdAt: "asc" }, select: { id: true, variantId: true, quantity: true, attributes: true, attributesKey: true } } },
  });
  if (!loser) return null;

  // Cancel the open card payment before anything is taken from the cart behind it — the same
  // settlement logging out makes, and it reports back. Imported where it is used, as cartChanged
  // does it above: the checkout module pulls in Stripe and order placement, and every storefront
  // page that can add to a cart imports this one.
  const { settleCartPayment } = await import("@/server/modules/checkout");
  if (!(await settleCartPayment(storeId, loser.id))) return null;
  await db.$transaction(async (tx) => {
    // settleCartPayment does both of these when it cancels an intent, and does nothing at all when
    // there is no intent to cancel or Stripe is not configured — the holds are this cart's either
    // way, and once it is MERGED no path is left that would release them.
    await releaseCartReservations(tx, storeId, loser.id);
    await releaseCartGiftCardHolds(tx, storeId, loser.id);
  });

  let moved = 0;
  for (const line of loser.lines) {
    // The key is derived from the normalized attributes exactly as addToCart derives it, not copied
    // from the row: `attributesKey` is the identity `cartId_variantId_attributesKey` holds, and a
    // row written before (or outside) the normalizing path can carry a key that no longer hashes its
    // own attributes. Deriving it here makes such a row self-heal on the way across instead of
    // arriving as a line the next add-to-cart cannot find.
    const attributes = normalizeLineAttributes(line.attributes);
    const attributesKey = lineAttributesKey(attributes);
    const existing = await db.cartLine.findUnique({ where: { cartId_variantId_attributesKey: { cartId: winner.id, variantId: line.variantId, attributesKey } } });
    const held = existing?.quantity ?? 0;
    let ceiling: number;
    try {
      ceiling = (await sellableCeiling(storeId, line.variantId, winner.id, { wantsAttributes: attributes.length > 0, excludeLineId: existing?.id ?? null })).ceiling;
    } catch (e) {
      if (e instanceof UserError) continue; // gone from the catalogue, or no longer a gift card
      throw e;
    }
    // take what fits, and never take away from what this browser already had
    const next = Math.min(held + line.quantity, MAX_LINE_QUANTITY, Math.max(ceiling, held));
    if (next <= held) continue;
    try {
      if (existing) await db.cartLine.update({ where: { id: existing.id }, data: { quantity: next } });
      else await db.cartLine.create({ data: { storeId, cartId: winner.id, variantId: line.variantId, quantity: next, attributes, attributesKey } });
      // gone from the cart it came from, so re-running the merge after a failure part-way through
      // cannot add the same units twice — and what is left on the loser is what did not come across
      await db.cartLine.delete({ where: { id: line.id } });
    } catch (e) {
      // the caller only logs, so the ids and the count that is still unmoved are written here
      console.error("[cart] the merge stopped part-way", { storeId, winnerCartId: winner.id, loserCartId: loser.id, linesMoved: moved, linesLeft: loser.lines.length - moved }, e);
      throw e;
    }
    moved++;
  }

  // Only now is the losing cart spent: unlinked — the same thing logging out clears, and what keeps
  // a shared browser from inheriting it — and out of ACTIVE, so `ensureCart` can never hand it back
  // and a second login finds nothing to merge. The intent id goes with it: the column is unique and
  // a cart nobody can reach must not sit on one. Money that went through anyway is still safe, the
  // webhook finds the cart by the intent's own `metadata.cartId` (checkout/stripe-orders.ts) and the
  // pricing snapshot is left in place, so the payment still becomes an order, flagged as made for an
  // earlier version of the checkout.
  await db.cart.update({ where: { id: loser.id }, data: { status: "MERGED", customerId: null, stripePaymentIntentId: null, stripePaymentIntentStatus: null } });

  if (moved) {
    await db.cart.update({ where: { id: winner.id }, data: { lastActivityAt: new Date() } });
    // this cart gained lines, so a card payment open on it is priced for the cart before the merge
    await cartChanged(storeId, winner.id);
  }
  return { mergedCartId: loser.id, linesMoved: moved };
}

export async function updateCartLine(storeId: string, cartId: string, lineId: string, quantity: number) {
  const line = await db.cartLine.findFirst({ where: { id: lineId, cartId, storeId } });
  if (!line) throw new UserError("That item is no longer in your cart");
  if (quantity <= 0) {
    await db.cartLine.delete({ where: { id: line.id } });
    trackServerEvent(storeId, "REMOVE_FROM_CART", { cartId, variantId: line.variantId, quantity: line.quantity });
  } else {
    const q = Math.min(quantity, MAX_LINE_QUANTITY);
    await assertSellable(storeId, line.variantId, q, cartId, { excludeLineId: line.id });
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
