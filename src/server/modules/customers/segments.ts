import "server-only";
import { db } from "@/server/db";
import { buildSegmentWhere } from "@/lib/customers/segment-query";
import type { SegmentInput } from "@/lib/customers/schemas";
import { CustomerFieldError, prismaCode } from "./events";
import type { CustomerStoreContext } from "./queries";

/*
 * Saved customer segments (a name and a query). The query must parse and compile for the store's
 * currency before it is saved, so every saved segment can be listed.
 */

const MAX_SEGMENTS = 200;
const NAME_TAKEN = "A segment with this name already exists";

function assertValidQuery(store: CustomerStoreContext, query: string) {
  if (!query.trim()) throw new CustomerFieldError("query", "Enter a query to save as a segment");
  const compiled = buildSegmentWhere(query, { currency: store.currencyCode, now: new Date(), timeZone: store.ianaTimezone });
  if (!compiled.ok) throw new CustomerFieldError("query", compiled.error.message);
}

async function assertNameFree(storeId: string, name: string, exceptId: string | null) {
  const clash = await db.customerSegment.findFirst({ where: { storeId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (clash) throw new CustomerFieldError("name", NAME_TAKEN);
}

export async function createSegment(store: CustomerStoreContext, input: SegmentInput): Promise<{ id: string }> {
  assertValidQuery(store, input.query);
  await assertNameFree(store.id, input.name, null);
  if ((await db.customerSegment.count({ where: { storeId: store.id } })) >= MAX_SEGMENTS) throw new CustomerFieldError("name", `A store can have at most ${MAX_SEGMENTS} segments`);
  try {
    const row = await db.customerSegment.create({ data: { storeId: store.id, name: input.name, query: input.query.trim() }, select: { id: true } });
    return row;
  } catch (e) {
    if (prismaCode(e) === "P2002") throw new CustomerFieldError("name", NAME_TAKEN);
    throw e;
  }
}

/** Rename a segment and/or change its query (keys left out stay). */
export async function updateSegment(store: CustomerStoreContext, segmentId: string, patch: Partial<SegmentInput>): Promise<void> {
  const existing = await db.customerSegment.findFirst({ where: { id: segmentId, storeId: store.id }, select: { id: true } });
  if (!existing) throw new CustomerFieldError("_", "Segment not found");
  if (patch.query !== undefined) assertValidQuery(store, patch.query);
  if (patch.name !== undefined) await assertNameFree(store.id, patch.name, segmentId);
  try {
    const { count } = await db.customerSegment.updateMany({
      where: { id: segmentId, storeId: store.id },
      data: { ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.query !== undefined ? { query: patch.query.trim() } : {}) },
    });
    if (count === 0) throw new CustomerFieldError("_", "Segment not found");
  } catch (e) {
    if (prismaCode(e) === "P2002") throw new CustomerFieldError("name", NAME_TAKEN);
    throw e;
  }
}

export async function deleteSegment(storeId: string, segmentId: string): Promise<{ name: string }> {
  const existing = await db.customerSegment.findFirst({ where: { id: segmentId, storeId }, select: { id: true, name: true } });
  if (!existing) throw new CustomerFieldError("_", "Segment not found");
  await db.customerSegment.deleteMany({ where: { id: segmentId, storeId } });
  return { name: existing.name };
}
