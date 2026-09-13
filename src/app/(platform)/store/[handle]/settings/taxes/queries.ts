import "server-only";
import { db } from "@/server/db";

/**
 * Duplicate checks the taxes service does not make. Every query is scoped to the store.
 * - Rate names clash regardless of letter case: "VAT" and "vat" for one destination would both be
 *   charged (rows for a destination add up), doubling the tax.
 * - Two overrides for the same collection (or for shipping) and destination leave one of them dead
 *   (the engine silently takes the lowest), so only one is allowed.
 */
type Destination = { countryCode: string; provinceCode: string | null };

export function findRateNameClash(storeId: string, rateId: string | null, input: Destination & { title: string }) {
  return db.taxRate.findFirst({
    where: {
      storeId,
      countryCode: input.countryCode,
      provinceCode: input.provinceCode,
      title: { equals: input.title, mode: "insensitive" },
      ...(rateId ? { id: { not: rateId } } : {}),
    },
    select: { title: true },
  });
}

export function findOverrideClash(storeId: string, overrideId: string | null, input: Destination & { isShipping: boolean; collectionId: string | null }) {
  return db.taxOverride.findFirst({
    where: {
      storeId,
      countryCode: input.countryCode,
      provinceCode: input.provinceCode,
      ...(input.isShipping ? { isShipping: true } : { isShipping: false, collectionId: input.collectionId }),
      ...(overrideId ? { id: { not: overrideId } } : {}),
    },
    select: { collection: { select: { title: true } } },
  });
}
