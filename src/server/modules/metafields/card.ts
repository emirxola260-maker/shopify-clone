import "server-only";
import { referenceIds, referenceTarget, type ReferenceTarget } from "@/lib/metafields/types";
import type { OwnerType } from "@/lib/metafields/owners";
import { getOwnerMetafields, type OwnerMetafield } from "./values";
import { referenceLabels } from "./references";

/**
 * What the metafields card on a product, collection, customer or order needs: the owner's fields
 * plus a readable label for every id a reference value holds, so saved links show names instead of
 * ids. One query per referenced resource, whatever the number of fields.
 */
export type MetafieldCardField = OwnerMetafield & { referenceLabels: Record<string, string> };

export async function loadMetafieldCard(storeId: string, ownerType: OwnerType, ownerId: string): Promise<MetafieldCardField[]> {
  const fields = await getOwnerMetafields(storeId, ownerType, ownerId);
  const byTarget: Partial<Record<ReferenceTarget, string[]>> = {};
  for (const f of fields) {
    const target = referenceTarget(f.type);
    if (!target || !f.value) continue;
    (byTarget[target] ??= []).push(...referenceIds(f.type, f.value));
  }
  const labels = Object.keys(byTarget).length ? await referenceLabels(storeId, byTarget) : {};
  return fields.map((f) => {
    const target = referenceTarget(f.type);
    if (!target || !f.value) return { ...f, referenceLabels: {} };
    const ids = referenceIds(f.type, f.value);
    return { ...f, referenceLabels: Object.fromEntries(ids.map((id) => [id, labels[id]?.label ?? id])) };
  });
}
