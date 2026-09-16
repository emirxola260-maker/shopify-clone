import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate } from "@/server/cache";
import { sanitizeRichText, stripHtml } from "@/server/sanitize";
import { UserError } from "@/lib/action";
import { joinIdentifier } from "@/lib/metafields/identifiers";
import type { OwnerType } from "@/lib/metafields/owners";
import { isEmptyValue, listItems, normalizeValue, readValue, referenceIds, resolveType, type ReferenceTarget } from "@/lib/metafields/types";
import { parseStringArray } from "@/lib/metafields/types";
import { toValidationList, toValidationMap, type ValidationEntry, type ValidationMap } from "@/lib/metafields/validations";
import type { MetafieldValueInput } from "@/lib/metafields/schemas";
import { MetafieldFieldError } from "./errors";
import { ownerExists } from "./owners";
import { findReferences } from "./references";
import { ownerMetafieldsTag } from "./tags";

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

const TX = { timeout: 30_000, maxWait: 10_000 };

/** One metafield of an owner, as the admin editor shows it. */
export type OwnerMetafield = {
  namespace: string;
  key: string;
  type: string;
  /** Stored string, or null when the owner has no value for this definition. */
  value: string | null;
  definition: { id: string; name: string; description: string | null; validations: ValidationEntry[]; pinned: boolean } | null;
};

/**
 * Everything an owner can show in its metafields card: pinned definitions first (pinned order),
 * then the other definitions by name, then values without a definition ("unstructured", read-only).
 */
export async function getOwnerMetafields(storeId: string, ownerType: OwnerType, ownerId: string): Promise<OwnerMetafield[]> {
  const [defs, values] = await Promise.all([
    db.metafieldDefinition.findMany({ where: { storeId, ownerType }, orderBy: [{ pinnedPosition: { sort: "asc", nulls: "last" } }, { name: "asc" }] }),
    db.metafield.findMany({ where: { storeId, ownerType, ownerId }, orderBy: [{ namespace: "asc" }, { key: "asc" }], select: { namespace: true, key: true, type: true, value: true } }),
  ]);
  const byKey = new Map(values.map((v) => [joinIdentifier(v.namespace, v.key), v]));
  const out: OwnerMetafield[] = defs.map((d) => {
    const id = joinIdentifier(d.namespace, d.key);
    const v = byKey.get(id);
    // a value of another type (the definition changed around it) stays visible as unstructured
    if (v && v.type === d.type) byKey.delete(id);
    return {
      namespace: d.namespace,
      key: d.key,
      type: d.type,
      value: v && v.type === d.type ? v.value : null,
      definition: { id: d.id, name: d.name, description: d.description, validations: toValidationList(toValidationMap(d.validations)), pinned: d.pinnedPosition != null },
    };
  });
  for (const v of byKey.values()) out.push({ namespace: v.namespace, key: v.key, type: v.type, value: v.value, definition: null });
  return out;
}

const REFERENCE_LABELS: Record<ReferenceTarget, string> = {
  product: "Product",
  variant: "Product variant",
  collection: "Collection",
  customer: "Customer",
  page: "Page",
  file: "File",
  metaobject: "Metaobject entry",
};

/**
 * Check the references inside a set of canonical values: every id must exist in this store, files
 * must be of an accepted kind and metaobject entries must belong to the required definition.
 * Returns readable errors keyed by each item's field.
 */
export async function checkReferenceValues(client: Client, storeId: string, items: { field: string; type: string; value: string; validations: ValidationMap }[]): Promise<Record<string, string>> {
  const idsByTarget = new Map<ReferenceTarget, string[]>();
  for (const item of items) {
    const target = resolveType(item.type)?.spec.reference;
    if (!target) continue;
    idsByTarget.set(target, [...(idsByTarget.get(target) ?? []), ...referenceIds(item.type, item.value)]);
  }
  if (!idsByTarget.size) return {};
  const found = new Map<ReferenceTarget, Awaited<ReturnType<typeof findReferences>>>();
  for (const [target, ids] of idsByTarget) found.set(target, await findReferences(client, storeId, target, ids));

  const errors: Record<string, string> = {};
  for (const item of items) {
    const t = resolveType(item.type);
    const target = t?.spec.reference;
    if (!t || !target) continue;
    const ids = referenceIds(item.type, item.value);
    const kinds = parseStringArray(item.validations.fileTypes);
    for (const [i, id] of ids.entries()) {
      const prefix = t.list ? `Item ${i + 1}: ` : "";
      const ref = found.get(target)?.get(id);
      let error: string | null = null;
      if (target === "page") error = "Pages aren't available in this store yet";
      else if (!ref) error = `${REFERENCE_LABELS[target]} not found`;
      else if (target === "metaobject" && item.validations.metaobjectDefinitionId && ref.metaobjectDefinitionId !== item.validations.metaobjectDefinitionId) error = "Choose an entry of the definition this field uses";
      else if (target === "file" && kinds?.length && !kinds.includes(ref.fileType ?? "")) error = "This kind of file isn't accepted here";
      if (error) {
        errors[item.field] = prefix + error;
        break;
      }
    }
  }
  return errors;
}

/** Canonical value for a definition, sanitizing rich text. Returns null when the value clears. */
export function canonicalFor(type: string, raw: string, validations: ValidationMap, currency: string): { value: string | null } | { error: string } {
  if (isEmptyValue(type, raw)) return { value: null };
  const result = normalizeValue(type, raw, validations, { currency });
  if (!result.ok) return { error: result.error };
  if (resolveType(type)?.base === "rich_text_field") {
    const clean = sanitizeRichText(result.value).trim();
    return { value: stripHtml(clean) || /<img\b/i.test(clean) ? clean : null };
  }
  return { value: result.value };
}

export type SetOwnerMetafieldsResult = {
  /** Values written or removed. */
  changed: number;
  /** What is stored now for each namespace.key sent (null: no value). */
  values: Record<string, string | null>;
};

/**
 * Set an owner's metafield values. Only keys present in `values` change; an empty value removes
 * the metafield. Every value must belong to a definition of this owner type, pass its type and
 * validations, and reference only items of this store. On any problem nothing is written and a
 * MetafieldFieldError carries one message per "namespace.key".
 */
export async function setOwnerMetafields(storeId: string, ownerType: OwnerType, ownerId: string, values: MetafieldValueInput[]): Promise<SetOwnerMetafieldsResult> {
  const input = new Map(values.map((v) => [joinIdentifier(v.namespace, v.key), v]));
  const result = await db.$transaction(async (tx) => {
    if (!(await ownerExists(tx, storeId, ownerType, ownerId))) throw new UserError("This item no longer exists");
    const store = await tx.store.findUnique({ where: { id: storeId }, select: { currencyCode: true } });
    if (!store) throw new UserError("Store not found");
    const defs = await tx.metafieldDefinition.findMany({ where: { storeId, ownerType } });
    const defByKey = new Map(defs.map((d) => [joinIdentifier(d.namespace, d.key), d]));

    const errors: Record<string, string> = {};
    const planned: { field: string; def: (typeof defs)[number]; value: string | null; validations: ValidationMap }[] = [];
    for (const [field, v] of input) {
      const def = defByKey.get(field);
      if (!def) {
        errors[field] = "Only values with a definition can be edited";
        continue;
      }
      const validations = toValidationMap(def.validations);
      const canonical = canonicalFor(def.type, v.value, validations, store.currencyCode);
      if ("error" in canonical) errors[field] = canonical.error;
      else planned.push({ field, def, value: canonical.value, validations });
    }
    const refErrors = await checkReferenceValues(
      tx,
      storeId,
      planned.filter((p) => p.value !== null).map((p) => ({ field: p.field, type: p.def.type, value: p.value as string, validations: p.validations })),
    );
    Object.assign(errors, refErrors);
    if (Object.keys(errors).length) throw new MetafieldFieldError(errors);

    const existing = await tx.metafield.findMany({ where: { storeId, ownerType, ownerId, OR: planned.map((p) => ({ namespace: p.def.namespace, key: p.def.key })) } });
    const existingByKey = new Map(existing.map((m) => [joinIdentifier(m.namespace, m.key), m]));
    let changed = 0;
    const stored: Record<string, string | null> = {};
    for (const p of planned) {
      const before = existingByKey.get(p.field);
      stored[p.field] = p.value;
      if (p.value === null) {
        if (before) {
          await tx.metafield.delete({ where: { id: before.id } });
          changed++;
        }
        continue;
      }
      if (before && before.value === p.value && before.type === p.def.type && before.definitionId === p.def.id) continue;
      await tx.metafield.upsert({
        where: { storeId_ownerType_ownerId_namespace_key: { storeId, ownerType, ownerId, namespace: p.def.namespace, key: p.def.key } },
        create: { storeId, ownerType, ownerId, namespace: p.def.namespace, key: p.def.key, type: p.def.type, value: p.value, definitionId: p.def.id },
        update: { type: p.def.type, value: p.value, definitionId: p.def.id },
      });
      changed++;
    }
    return { changed, values: stored };
  }, TX);
  if (result.changed) invalidate(ownerMetafieldsTag(storeId, ownerType, ownerId));
  return result;
}

export type StorefrontMetafields = Record<string, Record<string, { type: string; value: unknown }>>;

/**
 * An owner's metafields for themes: only definitions with storefront access, values parsed into
 * JSON-friendly shapes (numbers, booleans, objects, arrays; references as ids). Uncached; the
 * storefront goes through getStorefrontMetafields.
 */
export async function loadStorefrontMetafields(storeId: string, ownerType: OwnerType, ownerId: string): Promise<StorefrontMetafields> {
  const defs = await db.metafieldDefinition.findMany({ where: { storeId, ownerType, storefrontAccess: true }, select: { namespace: true, key: true, type: true } });
  if (!defs.length) return {};
  const allowed = new Map(defs.map((d) => [joinIdentifier(d.namespace, d.key), d.type]));
  const values = await db.metafield.findMany({ where: { storeId, ownerType, ownerId }, select: { namespace: true, key: true, type: true, value: true } });
  const out: StorefrontMetafields = {};
  for (const v of values) {
    const type = allowed.get(joinIdentifier(v.namespace, v.key));
    if (!type || type !== v.type) continue;
    const parsed = readValue(v.type, v.value);
    if (parsed === null) continue;
    (out[v.namespace] ??= {})[v.key] = { type: v.type, value: parsed };
  }
  return out;
}

/** Remove one referenced id from every metafield value that points at it (single values are deleted, lists lose the item). */
export async function removeMetafieldReferences(tx: Tx, storeId: string, types: string[], id: string) {
  const rows = await tx.metafield.findMany({ where: { storeId, type: { in: types }, value: { contains: id } }, select: { id: true, type: true, value: true, ownerType: true, ownerId: true } });
  const touched: { ownerType: OwnerType; ownerId: string }[] = [];
  for (const row of rows) {
    if (!referenceIds(row.type, row.value).includes(id)) continue;
    touched.push({ ownerType: row.ownerType, ownerId: row.ownerId });
    const items = resolveType(row.type)?.list ? (listItems(row.value) ?? []).filter((x) => x !== id) : [];
    if (items.length) await tx.metafield.update({ where: { id: row.id }, data: { value: JSON.stringify(items) } });
    else await tx.metafield.delete({ where: { id: row.id } });
  }
  return touched;
}
