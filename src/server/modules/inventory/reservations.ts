import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { moveInventory } from "./index";

type Tx = Prisma.TransactionClient;

export const CHECKOUT_RESERVATION_MINUTES = 30;

export type Allocation = { inventoryItemId: string; locationId: string; quantity: number };

/**
 * Hold stock for a checkout (available → reserved) so it cannot be sold to someone else
 * while the buyer pays. Replaces any earlier reservation of the same cart.
 */
export async function reserveForCart(tx: Tx, storeId: string, cartId: string, allocations: Allocation[], minutes = CHECKOUT_RESERVATION_MINUTES) {
  await releaseCartReservations(tx, storeId, cartId);
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  const groupId = randomUUID();
  for (const a of allocations) {
    if (a.quantity <= 0) continue;
    await moveInventory(tx, {
      storeId,
      inventoryItemId: a.inventoryItemId,
      locationId: a.locationId,
      changes: { available: -a.quantity, reserved: a.quantity },
      reason: "RESERVATION_CREATED",
      referenceDocumentUri: `cart:${cartId}`,
      groupId,
    });
    await tx.inventoryReservation.create({ data: { storeId, cartId, inventoryItemId: a.inventoryItemId, locationId: a.locationId, quantity: a.quantity, expiresAt } });
  }
  return expiresAt;
}

/** Give reserved stock back (reserved → available): checkout abandoned, payment failed or cart changed. */
export async function releaseCartReservations(tx: Tx, storeId: string, cartId: string) {
  const open = await tx.inventoryReservation.findMany({ where: { storeId, cartId, consumedAt: null, releasedAt: null } });
  const groupId = randomUUID();
  for (const r of open) {
    await moveInventory(tx, {
      storeId,
      inventoryItemId: r.inventoryItemId,
      locationId: r.locationId,
      changes: { available: r.quantity, reserved: -r.quantity },
      reason: "RESERVATION_DELETED",
      referenceDocumentUri: `cart:${cartId}`,
      groupId,
    });
  }
  if (open.length) await tx.inventoryReservation.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { releasedAt: new Date() } });
  return open.length;
}

/**
 * Turn a cart's reservations into committed stock for the order (reserved → committed).
 * Returns the reserved quantity per (inventoryItemId, locationId) so the caller only
 * commits the remainder from available.
 */
export async function consumeCartReservations(tx: Tx, storeId: string, cartId: string, orderId: string) {
  const open = await tx.inventoryReservation.findMany({ where: { storeId, cartId, consumedAt: null, releasedAt: null } });
  const consumed = new Map<string, number>();
  const groupId = randomUUID();
  for (const r of open) {
    await moveInventory(tx, {
      storeId,
      inventoryItemId: r.inventoryItemId,
      locationId: r.locationId,
      changes: { reserved: -r.quantity, committed: r.quantity },
      reason: "ORDER_PLACED",
      referenceDocumentUri: `order:${orderId}`,
      groupId,
    });
    const key = `${r.inventoryItemId}:${r.locationId}`;
    consumed.set(key, (consumed.get(key) ?? 0) + r.quantity);
  }
  if (open.length) await tx.inventoryReservation.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { consumedAt: new Date() } });
  return consumed;
}

/** Release every reservation that has expired (run from a job). */
export async function releaseExpiredReservations(tx: Tx, now = new Date()) {
  const expired = await tx.inventoryReservation.findMany({ where: { consumedAt: null, releasedAt: null, expiresAt: { lte: now } }, take: 500 });
  const byCart = new Map<string, string>();
  for (const r of expired) if (r.cartId) byCart.set(r.cartId, r.storeId);
  for (const [cartId, storeId] of byCart) await releaseCartReservations(tx, storeId, cartId);
  return byCart.size;
}
