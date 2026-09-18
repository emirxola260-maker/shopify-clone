import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate } from "@/server/cache";
import { UserError } from "@/lib/action";
import { ownerByType, OWNER_TYPES, type OwnerType } from "@/lib/metafields/owners";
import { checkValidations, normalizeValidations, resolveType, typeLabel } from "@/lib/metafields/types";
import { toValidationList, toValidationMap, type ValidationEntry } from "@/lib/metafields/validations";
import type { DefinitionInput } from "@/lib/metafields/schemas";
import { actorEventColumns, actorLabel, type ActorInput } from "@/server/modules/staff/actor";
import { MetafieldFieldError, prismaCode } from "./errors";
import { definitionsTag } from "./tags";

/*
 * Metafield definitions (Settings › Custom data). Every function takes the store id (the caller
 * checked membership and settings:write) and scopes each read and write to that store. A
 * definition is unique per store + owner type + namespace + key; its values are the Metafield rows
 * with the same owner type, namespace and key.
 */

type Tx = Prisma.TransactionClient;

const TX = { timeout: 30_000, maxWait: 10_000 };
export const MAX_PINNED = 20;
export const MAX_DEFINITIONS_PER_OWNER = 250;

export type DefinitionSummary = {
  id: string;
  ownerType: OwnerType;
  namespace: string;
  key: string;
  name: string;
  description: string | null;
  type: string;
  validations: ValidationEntry[];
  pinnedPosition: number | null;
  storefrontAccess: boolean;
  valueCount: number;
  updatedAt: Date;
};

const valuesWhere = (storeId: string, d: { ownerType: OwnerType; namespace: string; key: string }) => ({ storeId, ownerType: d.ownerType, namespace: d.namespace, key: d.key });

/** Number of definitions per owner type (owner types without any are 0). */
export async function definitionCounts(storeId: string): Promise<Record<OwnerType, number>> {
  const rows = await db.metafieldDefinition.groupBy({ by: ["ownerType"], where: { storeId }, _count: { _all: true } });
  const counts = Object.fromEntries(OWNER_TYPES.map((t) => [t, 0])) as Record<OwnerType, number>;
  for (const r of rows) counts[r.ownerType] = r._count._all;
  return counts;
}

/** Definitions of one owner type: pinned first (in pinned order), then the rest by name. */
export async function listDefinitions(storeId: string, ownerType: OwnerType): Promise<DefinitionSummary[]> {
  const [defs, counts] = await Promise.all([
    db.metafieldDefinition.findMany({ where: { storeId, ownerType }, orderBy: [{ pinnedPosition: { sort: "asc", nulls: "last" } }, { name: "asc" }] }),
    db.metafield.groupBy({ by: ["namespace", "key"], where: { storeId, ownerType }, _count: { _all: true } }),
  ]);
  const countOf = new Map(counts.map((c) => [`${c.namespace}.${c.key}`, c._count._all]));
  return defs.map((d) => ({
    id: d.id,
    ownerType: d.ownerType,
    namespace: d.namespace,
    key: d.key,
    name: d.name,
    description: d.description,
    type: d.type,
    validations: toValidationList(toValidationMap(d.validations)),
    pinnedPosition: d.pinnedPosition,
    storefrontAccess: d.storefrontAccess,
    valueCount: countOf.get(`${d.namespace}.${d.key}`) ?? 0,
    updatedAt: d.updatedAt,
  }));
}

export async function getDefinition(storeId: string, id: string): Promise<DefinitionSummary | null> {
  const d = await db.metafieldDefinition.findFirst({ where: { id, storeId } });
  if (!d) return null;
  const valueCount = await db.metafield.count({ where: valuesWhere(storeId, d) });
  return {
    id: d.id,
    ownerType: d.ownerType,
    namespace: d.namespace,
    key: d.key,
    name: d.name,
    description: d.description,
    type: d.type,
    validations: toValidationList(toValidationMap(d.validations)),
    pinnedPosition: d.pinnedPosition,
    storefrontAccess: d.storefrontAccess,
    valueCount,
    updatedAt: d.updatedAt,
  };
}

/** Check and normalize a definition's validations; the referenced metaobject definition must be in this store. */
async function prepareValidations(tx: Tx, storeId: string, type: string, entries: ValidationEntry[]): Promise<ValidationEntry[]> {
  const map = normalizeValidations(type, toValidationMap(entries));
  const errors = checkValidations(type, map);
  const fieldErrors: Record<string, string> = {};
  for (const [name, message] of Object.entries(errors)) fieldErrors[`validations.${name}`] = message;
  if (map.metaobjectDefinitionId && !fieldErrors["validations.metaobjectDefinitionId"]) {
    const exists = await tx.metaobjectDefinition.findFirst({ where: { id: map.metaobjectDefinitionId, storeId }, select: { id: true } });
    if (!exists) fieldErrors["validations.metaobjectDefinitionId"] = "Choose a metaobject definition";
  }
  if (Object.keys(fieldErrors).length) throw new MetafieldFieldError(fieldErrors);
  return toValidationList(map);
}

/**
 * Values already stored under this namespace and key (unstructured, or left by a definition that
 * was changed) must have the definition's type; they are adopted by it.
 */
async function assertExistingValuesFit(tx: Tx, storeId: string, ownerType: OwnerType, namespace: string, key: string, type: string) {
  const groups = await tx.metafield.groupBy({ by: ["type"], where: { storeId, ownerType, namespace, key }, _count: { _all: true } });
  const other = groups.find((g) => g.type !== type);
  if (other) {
    const n = other._count._all;
    throw new MetafieldFieldError({ type: `${n} existing value${n === 1 ? "" : "s"} for ${namespace}.${key} use the type ${typeLabel(other.type)}. Choose that type, or remove those values first.` });
  }
}

async function assertFreeIdentifier(tx: Tx, storeId: string, ownerType: OwnerType, namespace: string, key: string, exceptId: string | null) {
  const clash = await tx.metafieldDefinition.findFirst({ where: { storeId, ownerType, namespace, key, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (clash) throw new MetafieldFieldError({ key: `${namespace}.${key} is already used by another definition` });
}

async function nextPinnedPosition(tx: Tx, storeId: string, ownerType: OwnerType) {
  const pinned = await tx.metafieldDefinition.aggregate({ where: { storeId, ownerType, pinnedPosition: { not: null } }, _max: { pinnedPosition: true }, _count: { _all: true } });
  if (pinned._count._all >= MAX_PINNED) throw new UserError(`You can pin up to ${MAX_PINNED} definitions. Unpin one first.`);
  return (pinned._max.pinnedPosition ?? 0) + 1;
}

/** Renumber pinned definitions 1..n, keeping their order. */
async function compactPinned(tx: Tx, storeId: string, ownerType: OwnerType) {
  const pinned = await tx.metafieldDefinition.findMany({ where: { storeId, ownerType, pinnedPosition: { not: null } }, orderBy: [{ pinnedPosition: "asc" }, { name: "asc" }], select: { id: true, pinnedPosition: true } });
  for (const [i, d] of pinned.entries()) {
    if (d.pinnedPosition !== i + 1) await tx.metafieldDefinition.update({ where: { id: d.id }, data: { pinnedPosition: i + 1 } });
  }
}

function logStoreEvent(tx: Tx, storeId: string, actor: ActorInput, action: string, message: string) {
  return tx.event.create({ data: { storeId, subjectType: "STORE", subjectId: storeId, action, message, ...actorEventColumns(actor) } });
}

const who = (actor: ActorInput) => actorLabel(actor) ?? "Someone";
const ownerWord = (ownerType: OwnerType) => ownerByType(ownerType)?.singular ?? ownerType.toLowerCase();

/** Unique violations from concurrent writes read the same as the pre-check. */
async function withUniqueErrors<T>(input: { namespace: string; key: string }, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (prismaCode(e) === "P2002") throw new MetafieldFieldError({ key: `${input.namespace}.${input.key} is already used by another definition` });
    throw e;
  }
}

export async function createDefinition(storeId: string, ownerType: OwnerType, input: DefinitionInput, actor: ActorInput = null): Promise<{ id: string }> {
  if (!resolveType(input.type)) throw new MetafieldFieldError({ type: "Choose a type" });
  const result = await withUniqueErrors(input, () =>
    db.$transaction(async (tx) => {
      const total = await tx.metafieldDefinition.count({ where: { storeId, ownerType } });
      if (total >= MAX_DEFINITIONS_PER_OWNER) throw new UserError(`A ${ownerWord(ownerType)} can have at most ${MAX_DEFINITIONS_PER_OWNER} definitions`);
      await assertFreeIdentifier(tx, storeId, ownerType, input.namespace, input.key, null);
      const validations = await prepareValidations(tx, storeId, input.type, input.validations);
      await assertExistingValuesFit(tx, storeId, ownerType, input.namespace, input.key, input.type);
      const pinnedPosition = input.pinned ? await nextPinnedPosition(tx, storeId, ownerType) : null;
      const def = await tx.metafieldDefinition.create({
        data: {
          storeId,
          ownerType,
          namespace: input.namespace,
          key: input.key,
          name: input.name,
          description: input.description,
          type: input.type,
          validations,
          storefrontAccess: input.storefrontAccess,
          pinnedPosition,
        },
        select: { id: true },
      });
      await tx.metafield.updateMany({ where: { storeId, ownerType, namespace: input.namespace, key: input.key }, data: { definitionId: def.id } });
      await logStoreEvent(tx, storeId, actor, "metafield_definition_create", `${who(actor)} created the ${ownerWord(ownerType)} metafield definition "${input.name}"`);
      return def;
    }, TX),
  );
  invalidate(definitionsTag(storeId));
  return result;
}

/**
 * Edit a definition. The type, namespace and key can only change while no values exist (a stored
 * value would no longer match); pinning adds it at the end of the pinned list.
 */
export async function updateDefinition(storeId: string, id: string, input: DefinitionInput, actor: ActorInput = null): Promise<{ id: string }> {
  if (!resolveType(input.type)) throw new MetafieldFieldError({ type: "Choose a type" });
  await withUniqueErrors(input, () =>
    db.$transaction(async (tx) => {
      const def = await tx.metafieldDefinition.findFirst({ where: { id, storeId } });
      if (!def) throw new UserError("Definition not found");
      const valueCount = await tx.metafield.count({ where: valuesWhere(storeId, def) });
      const moved = input.namespace !== def.namespace || input.key !== def.key;
      if (valueCount > 0 && input.type !== def.type) {
        throw new MetafieldFieldError({ type: `The type can't change because ${valueCount} ${ownerWord(def.ownerType)}${valueCount === 1 ? " has a value" : "s have values"} for this definition` });
      }
      if (valueCount > 0 && moved) throw new MetafieldFieldError({ key: "The namespace and key can't change once values exist" });
      if (moved) {
        await assertFreeIdentifier(tx, storeId, def.ownerType, input.namespace, input.key, def.id);
        await assertExistingValuesFit(tx, storeId, def.ownerType, input.namespace, input.key, input.type);
      }
      const validations = await prepareValidations(tx, storeId, input.type, input.validations);
      let pinnedPosition = def.pinnedPosition;
      if (input.pinned && pinnedPosition == null) pinnedPosition = await nextPinnedPosition(tx, storeId, def.ownerType);
      if (!input.pinned) pinnedPosition = null;
      await tx.metafieldDefinition.update({
        where: { id: def.id },
        data: { namespace: input.namespace, key: input.key, name: input.name, description: input.description, type: input.type, validations, storefrontAccess: input.storefrontAccess, pinnedPosition },
      });
      if (moved) await tx.metafield.updateMany({ where: { storeId, ownerType: def.ownerType, namespace: input.namespace, key: input.key }, data: { definitionId: def.id } });
      if (def.pinnedPosition != null && pinnedPosition == null) await compactPinned(tx, storeId, def.ownerType);
      await logStoreEvent(tx, storeId, actor, "metafield_definition_update", `${who(actor)} updated the ${ownerWord(def.ownerType)} metafield definition "${input.name}"`);
    }, TX),
  );
  invalidate(definitionsTag(storeId));
  return { id };
}

/** Delete a definition and every value stored under it, in one transaction. Returns how many values went. */
export async function deleteDefinition(storeId: string, id: string, actor: ActorInput = null): Promise<{ deletedValues: number; name: string }> {
  const result = await db.$transaction(async (tx) => {
    const def = await tx.metafieldDefinition.findFirst({ where: { id, storeId } });
    if (!def) throw new UserError("Definition not found");
    const { count } = await tx.metafield.deleteMany({ where: { storeId, OR: [{ definitionId: def.id }, valuesWhere(storeId, def)] } });
    await tx.metafieldDefinition.delete({ where: { id: def.id } });
    if (def.pinnedPosition != null) await compactPinned(tx, storeId, def.ownerType);
    await logStoreEvent(tx, storeId, actor, "metafield_definition_delete", `${who(actor)} deleted the ${ownerWord(def.ownerType)} metafield definition "${def.name}" and ${count} value${count === 1 ? "" : "s"}`);
    return { deletedValues: count, name: def.name };
  }, TX);
  invalidate(definitionsTag(storeId));
  return result;
}

/** Pin (at the end of the pinned list) or unpin a definition. */
export async function setDefinitionPinned(storeId: string, id: string, pinned: boolean): Promise<void> {
  await db.$transaction(async (tx) => {
    const def = await tx.metafieldDefinition.findFirst({ where: { id, storeId }, select: { id: true, ownerType: true, pinnedPosition: true } });
    if (!def) throw new UserError("Definition not found");
    if (pinned === (def.pinnedPosition != null)) return;
    if (pinned) {
      await tx.metafieldDefinition.update({ where: { id: def.id }, data: { pinnedPosition: await nextPinnedPosition(tx, storeId, def.ownerType) } });
    } else {
      await tx.metafieldDefinition.update({ where: { id: def.id }, data: { pinnedPosition: null } });
      await compactPinned(tx, storeId, def.ownerType);
    }
  }, TX);
  invalidate(definitionsTag(storeId));
}

/** Put the pinned definitions of an owner type in this order (ids must be exactly the pinned ones). */
export async function reorderPinnedDefinitions(storeId: string, ownerType: OwnerType, ids: string[]): Promise<void> {
  await db.$transaction(async (tx) => {
    const pinned = await tx.metafieldDefinition.findMany({ where: { storeId, ownerType, pinnedPosition: { not: null } }, select: { id: true } });
    const current = new Set(pinned.map((d) => d.id));
    if (ids.length !== current.size || new Set(ids).size !== ids.length || ids.some((i) => !current.has(i))) {
      throw new UserError("The pinned definitions changed in the meantime. Reload the page and try again.");
    }
    for (const [i, defId] of ids.entries()) await tx.metafieldDefinition.update({ where: { id: defId }, data: { pinnedPosition: i + 1 } });
  }, TX);
  invalidate(definitionsTag(storeId));
}
