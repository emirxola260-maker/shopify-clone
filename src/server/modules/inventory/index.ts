import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { UserError } from "@/lib/action";
import { invalidate, tags } from "@/server/cache";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { inventoryLevelPayload } from "@/server/modules/webhooks/payloads";

type Tx = Prisma.TransactionClient;

export type QuantityName = "available" | "committed" | "reserved" | "incoming" | "damaged" | "safetyStock" | "qualityControl";

const LEDGER_NAME: Record<QuantityName, "AVAILABLE" | "COMMITTED" | "RESERVED" | "INCOMING" | "DAMAGED" | "SAFETY_STOCK" | "QUALITY_CONTROL"> = {
  available: "AVAILABLE",
  committed: "COMMITTED",
  reserved: "RESERVED",
  incoming: "INCOMING",
  damaged: "DAMAGED",
  safetyStock: "SAFETY_STOCK",
  qualityControl: "QUALITY_CONTROL",
};

/**
 * Reasons a movement can carry. Every value here is in the `InventoryAdjustmentReason` Postgres
 * enum (it has been since the init migration); this union is the narrower list the app writes.
 * The four MOVEMENT_* values are what a transfer between two of the store's own locations uses.
 */
export type InventoryReason =
  | "CORRECTION"
  | "CYCLE_COUNT_AVAILABLE"
  | "DAMAGED"
  | "MOVEMENT_CREATED"
  | "MOVEMENT_UPDATED"
  | "MOVEMENT_RECEIVED"
  | "MOVEMENT_CANCELED"
  | "OTHER"
  | "PROMOTION"
  | "QUALITY_CONTROL"
  | "RECEIVED"
  | "RESERVATION_CREATED"
  | "RESERVATION_DELETED"
  | "RESTOCK"
  | "SAFETY_STOCK"
  | "SHRINKAGE"
  | "ORDER_PLACED"
  | "ORDER_FULFILLED"
  | "FULFILLMENT_CANCELLED"
  | "ORDER_CANCELLED"
  | "ORDER_LINE_REMOVED"
  | "REFUND_RESTOCK";

export type MoveInventoryInput = {
  storeId: string;
  inventoryItemId: string;
  locationId: string;
  changes: Partial<Record<QuantityName, number>>;
  reason: InventoryReason;
  referenceDocumentUri?: string | null;
  userId?: string | null;
  groupId?: string;
};

/**
 * The single code path that changes stock. Increments the level's quantity columns
 * and appends one ledger row per quantity touched (shared groupId), in the caller's
 * transaction. Creates the level if the item was not stocked at the location yet.
 */
export async function moveInventory(tx: Tx, input: MoveInventoryInput) {
  const entries = Object.entries(input.changes).filter(([, d]) => d && d !== 0) as [QuantityName, number][];
  if (entries.length === 0) return null;
  const increments = Object.fromEntries(entries.map(([k, d]) => [k, { increment: d }]));
  const creates = Object.fromEntries(entries.map(([k, d]) => [k, d]));

  const level = await tx.inventoryLevel.upsert({
    where: { inventoryItemId_locationId: { inventoryItemId: input.inventoryItemId, locationId: input.locationId } },
    create: { storeId: input.storeId, inventoryItemId: input.inventoryItemId, locationId: input.locationId, ...creates },
    update: increments,
  });

  const groupId = input.groupId ?? randomUUID();
  await tx.inventoryAdjustment.createMany({
    data: entries.map(([name, delta]) => ({
      storeId: input.storeId,
      groupId,
      inventoryItemId: input.inventoryItemId,
      locationId: input.locationId,
      name: LEDGER_NAME[name],
      delta,
      quantityAfterChange: level[name],
      reason: input.reason,
      referenceDocumentUri: input.referenceDocumentUri ?? null,
      userId: input.userId ?? null,
    })),
  });
  // The one place stock changes, so the one place inventory_levels/update is emitted — orders,
  // fulfillments, refunds, reservations and the admin editor all arrive here. This runs inside the
  // busiest transaction in the app, which is why emitWebhook short-circuits on a process-local cache:
  // a store with no inventory endpoint pays nothing at all here. Whoever commits the transaction
  // kicks the queue (done(), afterOrderPlaced(), the Stripe route, setAvailableAction).
  await emitWebhook(tx, input.storeId, "INVENTORY_LEVELS_UPDATE", () =>
    inventoryLevelPayload(tx, input.storeId, { level, reason: input.reason, referenceDocumentUri: input.referenceDocumentUri ?? null, changes: Object.fromEntries(entries) }),
  );
  return level;
}

/** Set "available" to an absolute value (admin edit), recording the difference. */
export async function setAvailable(
  tx: Tx,
  input: { storeId: string; inventoryItemId: string; locationId: string; available: number; reason?: InventoryReason; userId?: string | null },
) {
  const current = await tx.inventoryLevel.findUnique({
    where: { inventoryItemId_locationId: { inventoryItemId: input.inventoryItemId, locationId: input.locationId } },
  });
  const delta = input.available - (current?.available ?? 0);
  if (delta === 0) {
    if (!current) {
      await tx.inventoryLevel.create({ data: { storeId: input.storeId, inventoryItemId: input.inventoryItemId, locationId: input.locationId } });
    }
    return;
  }
  await moveInventory(tx, {
    storeId: input.storeId,
    inventoryItemId: input.inventoryItemId,
    locationId: input.locationId,
    changes: { available: delta },
    reason: input.reason ?? "CORRECTION",
    userId: input.userId,
  });
}

/**
 * The admin edit, the Admin API and the returns receipt all set "available" through this: it checks
 * both rows belong to the store, records the difference, and expires the product caches. Callers that
 * run inside a request kick the job queue afterwards.
 */
export async function setInventoryAvailable(storeId: string, input: { inventoryItemId: string; locationId: string; available: number; reason?: InventoryReason; userId?: string | null }) {
  const [item, location] = await Promise.all([
    db.inventoryItem.findFirst({ where: { id: input.inventoryItemId, storeId }, select: { id: true, variant: { select: { productId: true } } } }),
    db.location.findFirst({ where: { id: input.locationId, storeId }, select: { id: true } }),
  ]);
  if (!item || !location) throw new UserError("Inventory item not found");
  await db.$transaction((tx) => setAvailable(tx, { storeId, inventoryItemId: item.id, locationId: location.id, available: input.available, reason: input.reason ?? "CORRECTION", userId: input.userId }));
  invalidate(tags.products(storeId), ...(item.variant ? [tags.product(item.variant.productId)] : []));
  return { productId: item.variant?.productId ?? null };
}

export async function listLocations(storeId: string, opts: { activeOnly?: boolean } = {}) {
  return db.location.findMany({
    where: { storeId, ...(opts.activeOnly ? { isActive: true } : {}) },
    orderBy: [{ isDefault: "desc" }, { fulfillmentPriority: "asc" }, { name: "asc" }],
  });
}

/** Inventory page rows: one per tracked variant at a location. */
export async function listInventoryRows(storeId: string, locationId: string, opts: { q?: string; take?: number; skip?: number } = {}) {
  const q = opts.q?.trim();
  const where: Prisma.ProductVariantWhereInput = {
    storeId,
    product: { status: { not: "ARCHIVED" } },
    inventoryItem: { tracked: true },
    ...(q
      ? { OR: [{ sku: { contains: q, mode: "insensitive" } }, { title: { contains: q, mode: "insensitive" } }, { product: { title: { contains: q, mode: "insensitive" } } }] }
      : {}),
  };
  const [total, variants] = await Promise.all([
    db.productVariant.count({ where }),
    db.productVariant.findMany({
      where,
      orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
      take: opts.take ?? 50,
      skip: opts.skip ?? 0,
      include: {
        product: { select: { id: true, title: true, featuredMedia: { select: { mediaFile: { select: { url: true, alt: true } } } } } },
        inventoryItem: { include: { inventoryLevels: { where: { locationId } } } },
      },
    }),
  ]);
  return {
    total,
    rows: variants.map((v) => {
      const level = v.inventoryItem.inventoryLevels[0];
      return {
        variantId: v.id,
        inventoryItemId: v.inventoryItemId,
        productId: v.product.id,
        productTitle: v.product.title,
        variantTitle: v.title,
        sku: v.sku,
        imageUrl: v.product.featuredMedia?.mediaFile.url ?? null,
        available: level?.available ?? 0,
        committed: level?.committed ?? 0,
        incoming: level?.incoming ?? 0,
        onHand: level ? level.available + level.committed + level.reserved + level.damaged + level.safetyStock + level.qualityControl : 0,
        stocked: Boolean(level),
      };
    }),
  };
}
