import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { cacheLife, cacheTag } from "next/cache";
import type { MarketStatus, Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate, tags } from "@/server/cache";
import { UserError } from "@/lib/action";
import { COUNTRIES, countryName } from "@/lib/countries";
import { marketPricing, pickCountry, pickMarket, type MarketPricing, type RoutableMarket } from "@/lib/commerce/markets";
import { shippingCountryCodes, shipsEverywhere } from "@/lib/commerce/shipping";
import { marketInputSchema, type MarketInput } from "@/lib/schemas/market";
import { actorEventColumns, actorLabel, type ActorInput } from "@/server/modules/staff/actor";

/**
 * Markets (docs/PLAN.md A.16): which countries a store prices differently, and what the storefront
 * prints for them. The pricing itself is the pure module in src/lib/commerce/markets.ts; this file
 * is the rows, the rules and the routing.
 *
 * Two invariants hold everything together. Every store has exactly one *primary* market — the
 * catch-all for every country no other market claims, pinned to the store currency and a zero
 * adjustment, so "the variant's price" always means "the price in the primary market". And a
 * country belongs to at most one market (a unique index on (storeId, countryCode)), so routing is
 * a lookup and never a priority puzzle.
 *
 * A store with no Market rows at all still works: every read falls back to the base market. That is
 * load-bearing, not a nicety — createTestStore() in tests/support/fixtures.ts runs no store seed.
 */

type Client = Prisma.TransactionClient | typeof db;

/** A store can have this many markets; the screen is a list, not a search. */
const MAX_MARKETS = 20;

/** The country the buyer last checked out to, so the catalogue keeps matching the checkout. */
export const marketCountryCookie = (storeId: string) => `sc_country_${storeId}`;

/** The store fields every market decision needs. */
export type MarketStore = { id: string; currencyCode: string; countryCode: string | null };

const regionSelect = { select: { countryCode: true }, orderBy: { countryCode: "asc" } } as const;

function toRoutable(row: { id: string; name: string; status: MarketStatus; isPrimary: boolean; priceAdjustmentBps: number; currencyCode: string | null; displayRate: Prisma.Decimal | null; regions: { countryCode: string }[] }): RoutableMarket {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    isPrimary: row.isPrimary,
    priceAdjustmentBps: row.priceAdjustmentBps,
    currencyCode: row.currencyCode,
    // the column is Decimal(18,6); a string keeps it exact all the way to the browser
    displayRate: row.displayRate ? row.displayRate.toString() : null,
    countryCodes: row.regions.map((r) => r.countryCode),
  };
}

// ───────────────────────── reads ─────────────────────────

/**
 * Every market of a store, shaped for the router. Uncached on purpose: this is what the cart, the
 * checkout and the API routes use, and none of them may depend on a "use cache" helper.
 */
export async function routableMarkets(client: Client, storeId: string): Promise<RoutableMarket[]> {
  const rows = await client.market.findMany({
    where: { storeId },
    orderBy: [{ isPrimary: "desc" }, { name: "asc" }],
    include: { regions: regionSelect },
  });
  return rows.map(toRoutable);
}

/**
 * One read of the market rows, and one of the store row, per request — however many times a request
 * asks. The header's cart count and the cart page's own section both call getCart in one render,
 * and a checkout action asks again; without this the busiest path in the app pays for the same rows
 * every time. React's cache() is a no-op outside a request (a job, a script, a test), where each
 * call simply reads again.
 */
const requestMarkets = cache((storeId: string) => routableMarkets(db, storeId));
const requestStore = cache((storeId: string) => db.store.findUnique({ where: { id: storeId }, select: { id: true, currencyCode: true, countryCode: true } }));

/** Rows for one read: shared across the request, except inside a transaction, which must see its own writes. */
function readMarkets(client: Client, storeId: string) {
  return client === db ? requestMarkets(storeId) : routableMarkets(client, storeId);
}

/** The same list for the storefront render path, where it may be cached and tagged. */
export async function marketRouting(storeId: string): Promise<RoutableMarket[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(tags.markets(storeId));
  return routableMarkets(db, storeId);
}

/** Markets as Settings › Markets lists them. */
export async function listMarkets(storeId: string) {
  const rows = await db.market.findMany({
    where: { storeId },
    orderBy: [{ isPrimary: "desc" }, { name: "asc" }],
    include: { regions: regionSelect },
  });
  return rows.map((row) => ({
    ...toRoutable(row),
    handle: row.handle,
    countries: row.regions.map((r) => ({ code: r.countryCode, name: countryName(r.countryCode) })),
  }));
}

export type MarketRow = Awaited<ReturnType<typeof listMarkets>>[number];

/**
 * The countries this store ships to, or **null meaning everywhere** — which is not the same as the
 * empty set, and is why this returns a union rather than a list. Settings › Markets asks before it
 * warns that a market names a country a buyer could never check out from.
 *
 * The rule itself is the checkout's, imported from src/lib/commerce/shipping.ts and not restated
 * here: no zone country rows at all, or any rest-of-world row, means every country ships. Two copies
 * of that would be two answers to one question — the admin's warning and the refusal at the address
 * step have to agree.
 *
 * Every zone of every profile and location group is read flat, deliberately: a country covered by
 * *any* zone is a country the store ships to, whichever profile prices it.
 *
 * A union that names no country anybody could pick is *everywhere* too, and that is checkout's third
 * branch rather than a nicety of this one: `shippingCountries` filters the real country list by the
 * union and falls back to every country when nothing is left, because an address form with no
 * countries on it cannot be completed. Zone rows carrying neither a code nor the rest-of-world
 * marker, or codes no country list knows, are both states the schema permits — and in either the
 * store still ships everywhere, so warning that every country of every market is unreachable would
 * be exactly the drift this read exists to prevent.
 */
export async function shippingCountryCodesForStore(storeId: string): Promise<Set<string> | null> {
  const rows = await db.deliveryZoneCountry.findMany({ where: { storeId }, select: { countryCode: true, restOfWorld: true } });
  if (shipsEverywhere(rows)) return null;
  const codes = shippingCountryCodes(rows);
  const known = COUNTRIES.filter((c) => codes.has(c.code)).map((c) => c.code);
  return known.length ? new Set(known) : null;
}

/** How a country is priced, with the base market for a store that has no rows yet. */
export async function marketForCountry(client: Client, store: MarketStore, countryCode: string | null): Promise<MarketPricing> {
  const markets = await readMarkets(client, store.id);
  return marketPricing(pickMarket(markets, countryCode), store.currencyCode);
}

/**
 * The market this request is in. A store whose only market is the primary one never reaches for
 * cookies() or headers() — which is what keeps every storefront page of every ordinary store as
 * static as it was before markets existed.
 */
export async function marketForRequest(client: Client, store: MarketStore, opts: { addressCountry?: string | null } = {}): Promise<MarketPricing> {
  const markets = await readMarkets(client, store.id);
  return marketPricing(pickMarket(markets, await countryFor(store, markets, opts.addressCountry)), store.currencyCode);
}

/** The same decision against an already-loaded list (the cached storefront read). */
export async function countryFor(store: MarketStore, markets: RoutableMarket[], addressCountry?: string | null): Promise<string | null> {
  if (addressCountry) return addressCountry;
  // nothing to route to: don't make the request dynamic to discover the primary market
  if (!markets.some((m) => !m.isPrimary && m.status === "ACTIVE")) return null;
  return pickCountry({ cookie: await cookieCountry(store.id), header: await headerCountry(), storeCountry: store.countryCode });
}

/** Next's code for "`cookies()` was called outside a request scope" (headers() uses the same one). */
const NO_REQUEST_SCOPE = "E251";

/**
 * The one throw from cookies()/headers() we may answer with "no country": there is no request here
 * at all (a queue job, a seed script, a unit test). Everything else these throw is how Next steers
 * its own render — a bailout, a prerender interrupt, "you called this inside generateStaticParams" —
 * and swallowing one would take the framework's control flow with it.
 */
function noCountryWhenThereIsNoRequest(e: unknown): null {
  if ((e as { __NEXT_ERROR_CODE?: string } | null)?.__NEXT_ERROR_CODE === NO_REQUEST_SCOPE) return null;
  throw e;
}

async function cookieCountry(storeId: string): Promise<string | null> {
  try {
    return (await cookies()).get(marketCountryCookie(storeId))?.value ?? null;
  } catch (e) {
    return noCountryWhenThereIsNoRequest(e);
  }
}

async function headerCountry(): Promise<string | null> {
  try {
    return (await headers()).get("x-vercel-ip-country");
  } catch (e) {
    return noCountryWhenThereIsNoRequest(e);
  }
}

/**
 * The market an /api caller is in. `/api` sits outside src/proxy.ts's matcher, so a route handler
 * inherits no StorefrontContext and has to resolve the market itself: the store comes from the
 * bearer token, the country from the same cookie and edge header the storefront reads.
 */
export async function marketForStore(storeId: string, fallbackCurrency: string): Promise<MarketPricing> {
  const store = await requestStore(storeId);
  return marketForRequest(db, store ?? { id: storeId, currencyCode: fallbackCurrency, countryCode: null });
}

// ───────────────────────── the cart's market ─────────────────────────

/**
 * Point a cart at the market its buyer is in *now*, and answer with it. Carts live 30 days, so a
 * cart made before the merchant created a market — or before the buyer's country changed — would
 * otherwise price at yesterday's rules while the catalogue on the same request prices at today's.
 * The shipping address wins once there is one: that is the country the order really ships to.
 */
export async function resolveCartMarket(storeId: string, cart: CartForMarket): Promise<MarketPricing | null> {
  const store = await requestStore(storeId);
  if (!store) return null;
  const market = await marketForRequest(db, store, { addressCountry: cart.countryCode });
  if (market.id !== cart.marketId && cart.status === "ACTIVE") await db.cart.update({ where: { id: cart.id }, data: { marketId: market.id } });
  return market;
}

/** The fields of a cart that decide its market — the caller has usually loaded the row already. */
export type CartForMarket = { id: string; marketId: string | null; countryCode: string | null; status: string };

/** The same for a cart the caller knows only by id (the checkout service, between its own reads). */
export async function refreshCartMarket(storeId: string, cartId: string): Promise<MarketPricing | null> {
  const cart = await db.cart.findFirst({ where: { id: cartId, storeId }, select: { id: true, marketId: true, countryCode: true, status: true } });
  return cart ? resolveCartMarket(storeId, cart) : null;
}

// ───────────────────────── writes ─────────────────────────

/**
 * The catch-all market every store has. Idempotent, like ensureDefaultDeliveryProfile: the partial
 * unique index would refuse a second one anyway, and the store seed may run again.
 */
export async function ensurePrimaryMarket(tx: Prisma.TransactionClient, store: { id: string; currencyCode?: string | null }) {
  const existing = await tx.market.findFirst({ where: { storeId: store.id, isPrimary: true }, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.market.create({
    data: { storeId: store.id, name: "Primary market", handle: "primary", status: "ACTIVE", isPrimary: true, priceAdjustmentBps: 0 },
    select: { id: true },
  });
  return created.id;
}

async function loadMarket(storeId: string, id: string) {
  const market = await db.market.findFirst({ where: { id, storeId }, include: { regions: regionSelect } });
  if (!market) throw new UserError("That market no longer exists. Refresh the page and try again.");
  return market;
}

/** "Iceland is already in the Nordics market" — the one rule a merchant trips over. */
async function assertCountriesFree(client: Client, storeId: string, countryCodes: string[], exceptMarketId: string | null) {
  const taken = await client.marketRegion.findMany({
    where: { storeId, countryCode: { in: countryCodes }, ...(exceptMarketId ? { marketId: { not: exceptMarketId } } : {}) },
    include: { market: { select: { name: true } } },
    orderBy: { countryCode: "asc" },
  });
  const clash = taken[0];
  if (clash) throw new UserError(`${countryName(clash.countryCode)} is already in the ${clash.market.name} market`);
}

async function assertHandleFree(client: Client, storeId: string, handle: string, exceptMarketId: string | null) {
  const clash = await client.market.findFirst({ where: { storeId, handle, ...(exceptMarketId ? { id: { not: exceptMarketId } } : {}) }, select: { name: true } });
  if (clash) throw new UserError(`You already have a market called ${clash.name}`);
}

/**
 * Both rules are checked inside the write's own transaction, but two merchants saving at the same
 * moment can still cross between the check and the insert: the unique indexes are what actually
 * decide. Turn that raw violation back into the sentence the merchant was meant to read.
 */
async function namingClashes<T>(storeId: string, input: MarketInput, exceptMarketId: string | null, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "P2002") throw e;
    await assertHandleFree(db, storeId, input.handle, exceptMarketId);
    await assertCountriesFree(db, storeId, input.countryCodes, exceptMarketId);
    throw new UserError("Your markets changed while you were editing. Refresh the page and try again.");
  }
}

export async function createMarket(storeId: string, raw: unknown, actor: ActorInput = null): Promise<MarketRow> {
  const input: MarketInput = marketInputSchema.parse(raw);
  if ((await db.market.count({ where: { storeId } })) >= MAX_MARKETS) throw new UserError(`A store can have ${MAX_MARKETS} markets. Remove one you no longer use.`);

  const id = await namingClashes(storeId, input, null, () =>
    db.$transaction(async (tx) => {
      await assertHandleFree(tx, storeId, input.handle, null);
      await assertCountriesFree(tx, storeId, input.countryCodes, null);
      const market = await tx.market.create({
        data: {
          storeId,
          name: input.name,
          handle: input.handle,
          status: input.status,
          isPrimary: false,
          priceAdjustmentBps: input.priceAdjustmentBps,
          currencyCode: input.displayCurrencyCode,
          displayRate: input.displayRate,
          regions: { create: input.countryCodes.map((countryCode) => ({ storeId, countryCode })) },
        },
        select: { id: true },
      });
      await logMarketEvent(tx, storeId, "market_created", `${actorLabel(actor) ?? "Someone"} created the ${input.name} market`, actor);
      return market.id;
    }),
  );
  invalidate(tags.markets(storeId));
  return (await listMarkets(storeId)).find((m) => m.id === id)!;
}

export async function updateMarket(storeId: string, id: string, raw: unknown, actor: ActorInput = null): Promise<MarketRow> {
  const market = await loadMarket(storeId, id);
  if (market.isPrimary) throw new UserError("Your primary market is every country no other market covers. It prices at your product prices and can't be changed.");
  const input: MarketInput = marketInputSchema.parse(raw);

  await namingClashes(storeId, input, id, () =>
    db.$transaction(async (tx) => {
      await assertHandleFree(tx, storeId, input.handle, id);
      await assertCountriesFree(tx, storeId, input.countryCodes, id);
      // the country list is rewritten in two statements, not one round trip per country: a market
      // may hold all of them, and 200-odd awaited upserts spend a transaction's whole budget
      await tx.marketRegion.deleteMany({ where: { marketId: id } });
      await tx.marketRegion.createMany({ data: input.countryCodes.map((countryCode) => ({ storeId, marketId: id, countryCode })) });
      await tx.market.update({
        where: { id },
        data: {
          name: input.name,
          handle: input.handle,
          status: input.status,
          priceAdjustmentBps: input.priceAdjustmentBps,
          currencyCode: input.displayCurrencyCode,
          displayRate: input.displayRate,
        },
      });
      await logMarketEvent(tx, storeId, "market_updated", `${actorLabel(actor) ?? "Someone"} updated the ${input.name} market`, actor);
    }),
  );
  invalidate(tags.markets(storeId));
  return (await listMarkets(storeId)).find((m) => m.id === id)!;
}

/**
 * Turn a market on or off. Worth its own Event row: activating one changes the price every buyer in
 * those countries sees, which is exactly the kind of thing a merchant later wants to date.
 */
export async function setMarketStatus(storeId: string, id: string, status: MarketStatus, actor: ActorInput = null) {
  const market = await loadMarket(storeId, id);
  if (market.isPrimary) throw new UserError("Your primary market is the catch-all for every other country, so it can't be turned off.");
  if (market.status === status) return market;
  const updated = await db.$transaction(async (tx) => {
    const row = await tx.market.update({ where: { id }, data: { status } });
    const what = status === "ACTIVE" ? "activated" : "deactivated";
    await logMarketEvent(tx, storeId, `market_${what}`, `${actorLabel(actor) ?? "Someone"} ${what} the ${market.name} market`, actor);
    return row;
  });
  invalidate(tags.markets(storeId));
  return updated;
}

/**
 * Remove a market. Its countries fall back to the primary market at once; live carts in it are
 * re-priced on their next checkout action (Cart.marketId is SetNull), and orders already placed
 * keep the adjustment and presentment they were bought at, which is why those columns are
 * denormalized onto Order.
 */
export async function deleteMarket(storeId: string, id: string, actor: ActorInput = null) {
  const market = await loadMarket(storeId, id);
  if (market.isPrimary) throw new UserError("Your primary market can't be removed: it's the catch-all for every country your other markets don't cover.");
  await db.$transaction(async (tx) => {
    await tx.market.delete({ where: { id } });
    await logMarketEvent(tx, storeId, "market_deleted", `${actorLabel(actor) ?? "Someone"} removed the ${market.name} market`, actor);
  });
  invalidate(tags.markets(storeId));
  return { name: market.name, countryCodes: market.regions.map((r) => r.countryCode) };
}

function logMarketEvent(tx: Prisma.TransactionClient, storeId: string, action: string, message: string, actor: ActorInput) {
  return tx.event.create({
    data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, ...actorEventColumns(actor) },
  });
}
