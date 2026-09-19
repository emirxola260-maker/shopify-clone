import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { normalizeDiscountCode, type DiscountDefinition } from "@/lib/commerce/discounts";
import { normalizeEmail } from "@/lib/customers/schemas";
import type { DeliveryProfileInput } from "@/lib/commerce/shipping";
import type { TaxOverrideInput, TaxRateInput } from "@/lib/commerce/tax";
import type { RoutingLocation, StockLevel } from "@/lib/commerce/routing";
import type { AddressInput } from "@/server/modules/orders/core";
import { liveCartGiftCardHolds } from "@/server/modules/gift-cards";
import { normalizeLineAttributes, type LineAttribute } from "@/server/modules/cart/attributes";
import { baseMarket, marketPrice, marketPricing, type MarketPricing } from "@/lib/commerce/markets";
import { readCheckoutSettings } from "@/lib/schemas/checkout-settings";

type Client = Prisma.TransactionClient | typeof db;

/**
 * Everything checkout pricing needs, loaded from the database and shaped for the pure
 * engines in src/lib/commerce. Loading is separate from pricing so the same snapshot of data
 * can be priced inside a transaction (manual path) or outside (checkout page).
 */

export type CheckoutCartLine = {
  id: string;
  variantId: string;
  productId: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  vendor: string | null;
  imageUrl: string | null;
  quantity: number;
  unitPrice: number;
  taxable: boolean;
  requiresShipping: boolean;
  weightGrams: number;
  inventoryItemId: string;
  tracked: boolean;
  inventoryPolicy: "DENY" | "CONTINUE";
  deliveryProfileId: string | null;
  collectionIds: string[];
  /** product is active and published */
  purchasable: boolean;
  /** a gift card product: never discounted or taxed, and gift cards can't pay for it */
  isGiftCard: boolean;
  /** the buyer's own words on this line (today: who a gift card is for). Empty on almost every line. */
  attributes: LineAttribute[];
};

/** A gift card the buyer applied to this checkout, with what it can still pay. */
export type CheckoutGiftCard = {
  id: string;
  lastCharacters: string;
  balance: number;
  currencyCode: string;
  enabled: boolean;
  deactivatedAt: Date | null;
  expiresOn: Date | null;
  appliedAt: Date;
};

export type CheckoutPickupLocation = {
  id: string;
  name: string;
  isActive: boolean;
  localPickupEnabled: boolean;
  pickupTime: string;
  instructions: string | null;
  address: { address1: string | null; address2: string | null; city: string | null; provinceCode: string | null; zip: string | null; countryCode: string; phone: string | null };
};

export type CheckoutContext = NonNullable<Awaited<ReturnType<typeof loadCheckoutContext>>>;

function toAddressInput(a: { firstName: string | null; lastName: string | null; company: string | null; address1: string | null; address2: string | null; city: string | null; province: string | null; provinceCode: string | null; country: string | null; countryCode: string | null; zip: string | null; phone: string | null } | null): AddressInput | null {
  if (!a || !a.countryCode || !a.address1 || !a.city || !a.lastName) return null;
  return {
    firstName: a.firstName,
    lastName: a.lastName,
    company: a.company,
    address1: a.address1,
    address2: a.address2,
    city: a.city,
    province: a.province,
    provinceCode: a.provinceCode,
    country: a.country,
    countryCode: a.countryCode,
    zip: a.zip,
    phone: a.phone,
  };
}

const discountInclude = { items: true, customers: { select: { customerId: true } } } satisfies Prisma.DiscountInclude;
type DiscountRow = Prisma.DiscountGetPayload<{ include: typeof discountInclude }>;

export function toDiscountDefinition(d: DiscountRow): DiscountDefinition {
  return {
    id: d.id,
    title: d.title,
    method: d.method,
    type: d.type,
    discountClass: d.discountClass,
    startsAt: d.startsAt,
    endsAt: d.endsAt,
    usageLimit: d.usageLimit,
    usageCount: d.usageCount,
    appliesOncePerCustomer: d.appliesOncePerCustomer,
    usesPerOrderLimit: d.usesPerOrderLimit,
    combinesWithOrderDiscounts: d.combinesWithOrderDiscounts,
    combinesWithProductDiscounts: d.combinesWithProductDiscounts,
    combinesWithShippingDiscounts: d.combinesWithShippingDiscounts,
    customerSelectionType: d.customerSelectionType,
    minimumRequirementType: d.minimumRequirementType,
    minimumSubtotal: d.minimumSubtotal,
    minimumQuantity: d.minimumQuantity,
    customerGetsItemsType: d.customerGetsItemsType,
    valueType: d.valueType,
    percentageBps: d.percentageBps,
    amount: d.amount,
    appliesOnEachItem: d.appliesOnEachItem,
    customerGetsQuantity: d.customerGetsQuantity,
    customerBuysItemsType: d.customerBuysItemsType,
    customerBuysValueType: d.customerBuysValueType,
    customerBuysQuantity: d.customerBuysQuantity,
    customerBuysAmount: d.customerBuysAmount,
    maximumShippingPrice: d.maximumShippingPrice,
    destinationSelectionType: d.destinationSelectionType,
    destinationCountryCodes: d.destinationCountryCodes,
    includeRestOfWorld: d.includeRestOfWorld,
    items: d.items.map((i) => ({ role: i.role, productId: i.productId, variantId: i.variantId, collectionId: i.collectionId })),
    customerIds: d.customers.map((c) => c.customerId),
  };
}

/** Resolve codes the buyer entered to discount definitions (null = no such code). */
export async function resolveDiscountCodes(client: Client, storeId: string, codes: string[]) {
  const normalized = codes.map(normalizeDiscountCode);
  const rows = normalized.length
    ? await client.discountRedeemCode.findMany({ where: { storeId, codeNormalized: { in: normalized } }, include: { discount: { include: discountInclude } } })
    : [];
  return normalized.map((code) => {
    const hit = rows.find((r) => r.codeNormalized === code && r.discount.method === "CODE");
    return { code, redeemCodeId: hit?.id ?? null, discount: hit ? toDiscountDefinition(hit.discount) : null };
  });
}

export async function loadCheckoutContext(client: Client, storeId: string, cartId: string, now: Date) {
  const cart = await client.cart.findFirst({
    where: { id: cartId, storeId },
    include: {
      lines: {
        orderBy: { createdAt: "asc" },
        include: {
          variant: {
            include: {
              product: {
                select: {
                  id: true,
                  title: true,
                  status: true,
                  publishedAt: true,
                  vendor: true,
                  isGiftCard: true,
                  collections: { select: { collectionId: true } },
                  media: { take: 1, orderBy: { position: "asc" }, include: { mediaFile: { select: { url: true } } } },
                },
              },
              media: { include: { mediaFile: { select: { url: true } } } },
              inventoryItem: { select: { tracked: true, requiresShipping: true, weightGrams: true } },
            },
          },
        },
      },
      discountCodes: { orderBy: { position: "asc" } },
      appliedGiftCards: {
        orderBy: { createdAt: "asc" },
        include: { giftCard: { select: { id: true, storeId: true, lastCharacters: true, balance: true, currencyCode: true, enabled: true, deactivatedAt: true, expiresOn: true } } },
      },
      shippingAddress: true,
      billingAddress: true,
      market: { include: { regions: { select: { countryCode: true } } } },
      customer: { select: { id: true, taxExempt: true, email: true, firstName: true, lastName: true } },
      order: { select: { id: true, statusPageToken: true } },
    },
  });
  if (!cart) return null;

  const store = await client.store.findUniqueOrThrow({
    where: { id: storeId },
    select: { id: true, name: true, currencyCode: true, taxesIncluded: true, taxShipping: true, countryCode: true, provinceCode: true, checkoutSettings: true, customerAccounts: true, giftCardsEnabled: true },
  });

  /**
   * The one place the market's adjustment enters checkout. Because it arrives as the line's unit
   * price, everything downstream is already right: discounts, tax, the frozen snapshot and its
   * hash, LineItem.originalUnitPrice, refunds. The cart's market is re-resolved by the cart module
   * and by setShippingAddress; here it is simply read.
   */
  const market: MarketPricing = cart.market
    ? marketPricing({ ...cart.market, displayRate: cart.market.displayRate ? cart.market.displayRate.toString() : null, countryCodes: cart.market.regions.map((r) => r.countryCode) }, store.currencyCode)
    : baseMarket(store.currencyCode);

  const lines: CheckoutCartLine[] = cart.lines.map((l) => {
    const v = l.variant;
    return {
      id: l.id,
      variantId: v.id,
      productId: v.product.id,
      title: v.product.title,
      variantTitle: v.title === "Default Title" ? null : v.title,
      sku: v.sku,
      vendor: v.product.vendor,
      imageUrl: v.media?.mediaFile.url ?? v.product.media[0]?.mediaFile.url ?? null,
      quantity: l.quantity,
      unitPrice: marketPrice(v.price, market.priceAdjustmentBps),
      taxable: v.taxable,
      requiresShipping: v.inventoryItem.requiresShipping,
      weightGrams: v.inventoryItem.weightGrams,
      inventoryItemId: v.inventoryItemId,
      tracked: v.inventoryItem.tracked,
      inventoryPolicy: v.inventoryPolicy,
      deliveryProfileId: v.deliveryProfileId,
      collectionIds: v.product.collections.map((c) => c.collectionId),
      purchasable: v.product.status === "ACTIVE" && Boolean(v.product.publishedAt),
      isGiftCard: v.product.isGiftCard,
      // a Json column, so re-read through the normalizer rather than cast: a row written by an
      // older release (or by hand) must not reach the snapshot in a shape nothing downstream expects
      attributes: normalizeLineAttributes(l.attributes),
    };
  });
  // gift cards: the balance everyone else sees, plus what this cart is already holding of it.
  // A GiftCardHold takes the money off the card the moment the price is frozen, which is the whole
  // point — no second checkout may spend it — but for *this* cart it is the payment it is in the
  // middle of making, so pricing it as gone would tell the buyer on their own checkout page that
  // their gift card is empty. The exact twin of the reservation add-back below, and here beside it
  // so that no caller of loadCheckoutContext can ever get one half of "what this cart holds" without
  // the other.
  const ownHolds = cart.appliedGiftCards.length ? await liveCartGiftCardHolds(client, storeId, cart.id) : new Map<string, number>();
  const giftCards: CheckoutGiftCard[] = cart.appliedGiftCards
    .filter((a) => a.giftCard.storeId === storeId)
    .map((a) => ({ ...a.giftCard, balance: a.giftCard.balance + (ownHolds.get(a.giftCard.id) ?? 0), appliedAt: a.createdAt }));

  // stock: available everywhere, plus what this cart already holds in reservations
  const trackedItemIds = [...new Set(lines.filter((l) => l.tracked).map((l) => l.inventoryItemId))];
  const [levels, ownReservations] = trackedItemIds.length
    ? await Promise.all([
        client.inventoryLevel.findMany({ where: { storeId, inventoryItemId: { in: trackedItemIds } }, select: { inventoryItemId: true, locationId: true, available: true } }),
        client.inventoryReservation.findMany({ where: { storeId, cartId, consumedAt: null, releasedAt: null }, select: { inventoryItemId: true, locationId: true, quantity: true } }),
      ])
    : [[], []];
  const stockLevels: StockLevel[] = [...levels, ...ownReservations.map((r) => ({ inventoryItemId: r.inventoryItemId, locationId: r.locationId, available: r.quantity }))];

  const [locationRows, profileRows, taxRateRows, overrideRows, automaticRows, codes] = await Promise.all([
    client.location.findMany({ where: { storeId }, orderBy: [{ fulfillmentPriority: "asc" }, { createdAt: "asc" }] }),
    client.deliveryProfile.findMany({
      where: { storeId },
      include: {
        locationGroups: {
          include: {
            locations: { select: { locationId: true } },
            zones: { orderBy: { position: "asc" }, include: { countries: true, methodDefinitions: { orderBy: { position: "asc" }, include: { conditions: true } } } },
          },
        },
      },
    }),
    client.taxRate.findMany({ where: { storeId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    client.taxOverride.findMany({ where: { storeId } }),
    client.discount.findMany({ where: { storeId, method: "AUTOMATIC", startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }, include: discountInclude }),
    resolveDiscountCodes(client, storeId, cart.discountCodes.map((c) => c.code)),
  ]);

  const locations: RoutingLocation[] = locationRows.map((l) => ({ id: l.id, isActive: l.isActive, fulfillsOnlineOrders: l.fulfillsOnlineOrders, fulfillmentPriority: l.fulfillmentPriority, isDefault: l.isDefault }));
  const pickupLocations: CheckoutPickupLocation[] = locationRows
    .filter((l) => l.isActive && l.localPickupEnabled)
    .map((l) => ({
      id: l.id,
      name: l.name,
      isActive: l.isActive,
      localPickupEnabled: l.localPickupEnabled,
      pickupTime: l.localPickupTime,
      instructions: l.localPickupInstructions,
      address: { address1: l.address1, address2: l.address2, city: l.city, provinceCode: l.provinceCode, zip: l.zip, countryCode: l.countryCode, phone: l.phone },
    }));
  const profiles: DeliveryProfileInput[] = profileRows.map((p) => ({
    id: p.id,
    isDefault: p.isDefault,
    locationGroups: p.locationGroups.map((g) => ({
      id: g.id,
      locationIds: g.locations.map((x) => x.locationId),
      zones: g.zones.map((z) => ({
        id: z.id,
        name: z.name,
        position: z.position,
        countries: z.countries.map((c) => ({ countryCode: c.countryCode, restOfWorld: c.restOfWorld, provinceCodes: c.provinceCodes })),
        methodDefinitions: z.methodDefinitions.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          active: m.active,
          price: m.price,
          position: m.position,
          conditions: m.conditions.map((c) => ({ field: c.field, operator: c.operator, criteriaAmount: c.criteriaAmount, criteriaWeightGrams: c.criteriaWeightGrams })),
        })),
      })),
    })),
  }));
  const taxRates: TaxRateInput[] = taxRateRows.map((r) => ({ id: r.id, countryCode: r.countryCode, provinceCode: r.provinceCode, title: r.title, ratePpm: r.ratePpm }));
  const taxOverrides: TaxOverrideInput[] = overrideRows.map((o) => ({ collectionId: o.collectionId, isShipping: o.isShipping, countryCode: o.countryCode, provinceCode: o.provinceCode, ratePpm: o.ratePpm }));
  const automatic = automaticRows.map(toDiscountDefinition);

  /*
   * Discounts this buyer already used (appliesOncePerCustomer).
   *
   * The address is matched with `=` on `lower("email")`, never Prisma's `mode: "insensitive"`:
   * that compiles to ILIKE with the *searched* address as the pattern, and `_` and `%` are
   * ordinary, deliverable characters in a local part — so a guest whose address contains one would
   * inherit a stranger's redemption and be told the discount "can only be used once per customer".
   * The check is fail-closed, so a wrong match can only ever refuse. Both sides are folded because
   * `DiscountUsage.email` is written from `Order.email` rather than normalized on the column
   * (place.ts), and this read must not assume what a past write spelled.
   *
   * A null parameter compares to nothing, which is exactly what leaving that branch out meant:
   * `"customerId" = NULL` is NULL, not true, even for rows whose customerId is null. The guard
   * above still skips the query when neither half is present.
   *
   * `DiscountUsage.@@index([discountId, email])` cannot serve a `lower()` predicate, so this scans
   * the usage rows of the candidate discounts. That is the trade, taken deliberately: at this scale
   * it is cheaper than a second index that exists only for this read.
   */
  const candidateIds = [...automatic.map((d) => d.id), ...codes.flatMap((c) => (c.discount ? [c.discount.id] : []))];
  const email = normalizeEmail(cart.email);
  const customerId = cart.customerId;
  const used =
    candidateIds.length && (email || customerId)
      ? await client.$queryRaw<{ discountId: string }[]>`
          SELECT DISTINCT "discountId" FROM "DiscountUsage"
          WHERE "storeId" = ${storeId}
            AND "discountId" = ANY(${candidateIds}::text[])
            AND ("customerId" = ${customerId}::text OR lower("email") = ${email}::text)`
      : [];

  const settings = readCheckoutSettings(store.checkoutSettings);

  return {
    now,
    store,
    settings,
    market,
    cart: {
      id: cart.id,
      status: cart.status,
      email: cart.email,
      phone: cart.phone,
      acceptsMarketing: cart.acceptsMarketing,
      note: cart.note,
      customerId: cart.customerId,
      customer: cart.customer ? { email: cart.customer.email, firstName: cart.customer.firstName, lastName: cart.customer.lastName } : null,
      taxExempt: cart.customer?.taxExempt ?? false,
      shippingAddress: toAddressInput(cart.shippingAddress),
      billingAddress: toAddressInput(cart.billingAddress),
      selectedDeliveryHandle: cart.selectedDeliveryHandle,
      selectedDeliveryMethodType: cart.selectedDeliveryMethodType,
      pickupLocationId: cart.pickupLocationId,
      paymentProviderId: cart.paymentProviderId,
      stripePaymentIntentId: cart.stripePaymentIntentId,
      pricingHash: cart.pricingHash,
      pricingSnapshot: cart.pricingSnapshot,
      landingSite: cart.landingSite,
      referringSite: cart.referringSite,
      customerLocale: cart.customerLocale,
      order: cart.order,
      discountCodes: cart.discountCodes.map((c) => c.code),
    },
    giftCards,
    lines,
    stockLevels,
    locations,
    pickupLocations,
    profiles,
    taxRates,
    taxOverrides,
    automatic,
    codes,
    usedDiscountIds: [...new Set(used.map((u) => u.discountId))],
  };
}
