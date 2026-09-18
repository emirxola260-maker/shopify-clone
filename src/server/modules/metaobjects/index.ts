import "server-only";
import { db } from "@/server/db";
import { invalidate } from "@/server/cache";
import { UserError } from "@/lib/action";
import { MetafieldFieldError, prismaCode } from "@/server/modules/metafields/errors";
import { metaobjectsTag } from "@/server/modules/metafields/tags";
import { checkReferenceValues } from "@/server/modules/metafields/values";
import { actorEventColumns, actorLabel, actorUserId, type ActorInput } from "@/server/modules/staff/actor";
import type { MetaobjectDefinitionInput, MetaobjectEntryInput } from "@/lib/metafields/schemas";
import { normalizeValue, resolveType } from "@/lib/metafields/types";
import { toValidationList, toValidationMap, type ValidationEntry } from "@/lib/metafields/validations";

/**
 * Metaobjects: definitions (a type with its own fields) and entries (rows of that type). Fields
 * reuse the metafield type registry, so a metaobject field is validated exactly like a metafield.
 * Every query is scoped by storeId; a definition or entry of another store is never found.
 */

export const MAX_FIELDS = 40;
export const MAX_ENTRIES_PER_PAGE = 50;


export type FieldDefinitionView = { id: string; key: string; name: string; description: string | null; type: string; required: boolean; validations: ValidationEntry[]; position: number };
export type DefinitionView = {
  id: string;
  type: string;
  name: string;
  description: string | null;
  displayNameKey: string | null;
  storefrontAccess: boolean;
  fields: FieldDefinitionView[];
  entryCount: number;
  updatedAt: Date;
};

const toFieldView = (f: { id: string; key: string; name: string; description: string | null; type: string; required: boolean; validations: unknown; position: number }): FieldDefinitionView => ({
  id: f.id,
  key: f.key,
  name: f.name,
  description: f.description,
  type: f.type,
  required: f.required,
  validations: toValidationList(toValidationMap(f.validations)),
  position: f.position,
});

export async function listMetaobjectDefinitions(storeId: string): Promise<DefinitionView[]> {
  const [definitions, counts] = await Promise.all([
    db.metaobjectDefinition.findMany({ where: { storeId }, orderBy: { name: "asc" }, include: { fieldDefinitions: { orderBy: { position: "asc" } } } }),
    db.metaobject.groupBy({ by: ["definitionId"], where: { storeId }, _count: { _all: true } }),
  ]);
  const countOf = new Map(counts.map((c) => [c.definitionId, c._count._all]));
  return definitions.map((d) => ({
    id: d.id,
    type: d.type,
    name: d.name,
    description: d.description,
    displayNameKey: d.displayNameKey,
    storefrontAccess: d.storefrontAccess,
    fields: d.fieldDefinitions.map(toFieldView),
    entryCount: countOf.get(d.id) ?? 0,
    updatedAt: d.updatedAt,
  }));
}

export async function getMetaobjectDefinition(storeId: string, id: string): Promise<DefinitionView | null> {
  const d = await db.metaobjectDefinition.findFirst({ where: { id, storeId }, include: { fieldDefinitions: { orderBy: { position: "asc" } } } });
  if (!d) return null;
  const entryCount = await db.metaobject.count({ where: { storeId, definitionId: d.id } });
  return {
    id: d.id,
    type: d.type,
    name: d.name,
    description: d.description,
    displayNameKey: d.displayNameKey,
    storefrontAccess: d.storefrontAccess,
    fields: d.fieldDefinitions.map(toFieldView),
    entryCount,
    updatedAt: d.updatedAt,
  };
}

function checkFields(input: MetaobjectDefinitionInput) {
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  input.fields.forEach((f, i) => {
    if (seen.has(f.key)) errors[`fields.${i}.key`] = "Each field needs its own key";
    seen.add(f.key);
    if (!resolveType(f.type)) errors[`fields.${i}.type`] = "Choose a type";
  });
  if (input.displayNameKey && !seen.has(input.displayNameKey)) errors.displayNameKey = "Choose one of this definition's fields";
  if (Object.keys(errors).length) throw new MetafieldFieldError(errors);
}

export async function createMetaobjectDefinition(storeId: string, input: MetaobjectDefinitionInput, actor: ActorInput = null) {
  checkFields(input);
  try {
    const created = await db.metaobjectDefinition.create({
      data: {
        storeId,
        type: input.type,
        name: input.name,
        description: input.description,
        displayNameKey: input.displayNameKey ?? input.fields[0]?.key ?? null,
        createdByUserId: actorUserId(actor),
        fieldDefinitions: {
          create: input.fields.map((f, position) => ({
            storeId,
            key: f.key,
            name: f.name,
            description: f.description,
            type: f.type,
            required: f.required,
            validations: toValidationList(toValidationMap(f.validations)),
            position,
          })),
        },
      },
      select: { id: true },
    });
    invalidate(metaobjectsTag(storeId));
    return created;
  } catch (e) {
    if (prismaCode(e) === "P2002") throw new MetafieldFieldError({ type: "A definition with this type already exists" });
    throw e;
  }
}

/**
 * Save a definition's details and its field list. A field that is removed takes its values with it
 * (they can no longer be read), so the caller confirms first; changing a field's type is refused
 * once entries exist, for the same reason a metafield definition's type is fixed.
 */
export async function updateMetaobjectDefinition(storeId: string, id: string, input: MetaobjectDefinitionInput, actor: ActorInput = null) {
  checkFields(input);
  const current = await db.metaobjectDefinition.findFirst({ where: { id, storeId }, include: { fieldDefinitions: true } });
  if (!current) throw new UserError("Definition not found");
  const entryCount = await db.metaobject.count({ where: { storeId, definitionId: id } });
  const byKey = new Map(current.fieldDefinitions.map((f) => [f.key, f]));
  if (entryCount > 0) {
    const errors: Record<string, string> = {};
    input.fields.forEach((f, i) => {
      const before = byKey.get(f.key);
      if (before && before.type !== f.type) errors[`fields.${i}.type`] = "The type can't change once entries exist";
    });
    if (Object.keys(errors).length) throw new MetafieldFieldError(errors);
  }

  await db.$transaction(async (tx) => {
    const keep = new Set(input.fields.map((f) => f.key));
    const removed = current.fieldDefinitions.filter((f) => !keep.has(f.key));
    if (removed.length) await tx.metaobjectFieldDefinition.deleteMany({ where: { definitionId: id, key: { in: removed.map((f) => f.key) } } });
    for (const [position, f] of input.fields.entries()) {
      const data = { name: f.name, description: f.description, type: f.type, required: f.required, validations: toValidationList(toValidationMap(f.validations)), position };
      const before = byKey.get(f.key);
      if (before) await tx.metaobjectFieldDefinition.update({ where: { id: before.id }, data });
      else await tx.metaobjectFieldDefinition.create({ data: { storeId, definitionId: id, key: f.key, ...data } });
    }
    await tx.metaobjectDefinition.update({
      where: { id },
      data: { type: input.type, name: input.name, description: input.description, displayNameKey: input.displayNameKey ?? input.fields[0]?.key ?? null },
    });
    // values of removed fields are dropped from every entry
    if (removed.length) {
      const entries = await tx.metaobject.findMany({ where: { storeId, definitionId: id }, select: { id: true, fields: true } });
      for (const entry of entries) {
        const fields = { ...((entry.fields as Record<string, string>) ?? {}) };
        let changed = false;
        for (const f of removed)
          if (f.key in fields) {
            delete fields[f.key];
            changed = true;
          }
        if (changed) await tx.metaobject.update({ where: { id: entry.id }, data: { fields } });
      }
    }
  });
  invalidate(metaobjectsTag(storeId));
  if (actor) await db.event.create({ data: { storeId, subjectType: "STORE", subjectId: storeId, action: "metaobject_definition_updated", message: `${actorLabel(actor) ?? "Someone"} updated the ${input.name} metaobject definition`, ...actorEventColumns(actor) } });
  return { id };
}

export async function deleteMetaobjectDefinition(storeId: string, id: string) {
  const definition = await db.metaobjectDefinition.findFirst({ where: { id, storeId }, select: { id: true, name: true, type: true } });
  if (!definition) throw new UserError("Definition not found");
  const entries = await db.metaobject.count({ where: { storeId, definitionId: id } });
  await db.$transaction(async (tx) => {
    // references to its entries in metafield values are cleared first
    const ids = await tx.metaobject.findMany({ where: { storeId, definitionId: id }, select: { id: true } });
    for (const { id: entryId } of ids) await removeEntryReferences(tx, storeId, entryId);
    await tx.metaobjectDefinition.delete({ where: { id } });
  });
  invalidate(metaobjectsTag(storeId));
  return { name: definition.name, entries };
}

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/** Drop an entry's id from the metafield values that point at it, so nothing links to a gone entry. */
async function removeEntryReferences(tx: Tx, storeId: string, entryId: string) {
  const { removeMetafieldReferences } = await import("@/server/modules/metafields/values");
  await removeMetafieldReferences(tx, storeId, ["metaobject_reference", "list.metaobject_reference"], entryId);
}

// ───────────────────────── entries ─────────────────────────

export type EntryView = { id: string; handle: string; displayName: string; publishStatus: "ACTIVE" | "DRAFT"; fields: Record<string, string>; updatedAt: Date };

export async function listMetaobjects(storeId: string, definitionId: string, opts: { page?: number; q?: string } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const q = opts.q?.trim();
  const where = { storeId, definitionId, ...(q ? { OR: [{ handle: { contains: q, mode: "insensitive" as const } }, { displayName: { contains: q, mode: "insensitive" as const } }] } : {}) };
  const [total, rows] = await Promise.all([
    db.metaobject.count({ where }),
    db.metaobject.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * MAX_ENTRIES_PER_PAGE, take: MAX_ENTRIES_PER_PAGE }),
  ]);
  return {
    total,
    page,
    pageSize: MAX_ENTRIES_PER_PAGE,
    rows: rows.map((m) => ({ id: m.id, handle: m.handle, displayName: m.displayName, publishStatus: m.publishStatus, fields: (m.fields as Record<string, string>) ?? {}, updatedAt: m.updatedAt }) as EntryView),
  };
}

export async function getMetaobject(storeId: string, id: string) {
  const entry = await db.metaobject.findFirst({ where: { id, storeId }, include: { definition: { include: { fieldDefinitions: { orderBy: { position: "asc" } } } } } });
  if (!entry) return null;
  return {
    entry: { id: entry.id, handle: entry.handle, displayName: entry.displayName, publishStatus: entry.publishStatus, fields: (entry.fields as Record<string, string>) ?? {}, updatedAt: entry.updatedAt } as EntryView,
    definition: {
      id: entry.definition.id,
      type: entry.definition.type,
      name: entry.definition.name,
      description: entry.definition.description,
      displayNameKey: entry.definition.displayNameKey,
      storefrontAccess: entry.definition.storefrontAccess,
      fields: entry.definition.fieldDefinitions.map(toFieldView),
      entryCount: 0,
      updatedAt: entry.definition.updatedAt,
    } as DefinitionView,
  };
}

const handleFrom = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 255);

/**
 * Create or update one entry: every field is validated against its definition (types, rules and
 * store-scoped references), the display name follows the definition's chosen field, and the handle
 * is unique per definition.
 */
export async function saveMetaobject(storeId: string, definitionId: string, entryId: string | null, input: MetaobjectEntryInput, actor: ActorInput = null) {
  const definition = await db.metaobjectDefinition.findFirst({ where: { id: definitionId, storeId }, include: { fieldDefinitions: { orderBy: { position: "asc" } } } });
  if (!definition) throw new UserError("Definition not found");
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true } });

  const errors: Record<string, string> = {};
  const fields: Record<string, string> = {};
  const references: { field: string; type: string; value: string; validations: ReturnType<typeof toValidationMap> }[] = [];
  for (const f of definition.fieldDefinitions) {
    const raw = (input.fields[f.key] ?? "").trim();
    const validations = toValidationMap(f.validations);
    if (!raw) {
      if (f.required) errors[`fields.${f.key}`] = `${f.name} is required`;
      continue;
    }
    const normalized = normalizeValue(f.type, raw, validations, { currency: store.currencyCode });
    if (!normalized.ok) {
      errors[`fields.${f.key}`] = normalized.error;
      continue;
    }
    fields[f.key] = normalized.value;
    if (resolveType(f.type)?.spec.reference) references.push({ field: `fields.${f.key}`, type: f.type, value: normalized.value, validations });
  }
  if (references.length) {
    const referenceErrors = await checkReferenceValues(db, storeId, references);
    for (const [field, message] of Object.entries(referenceErrors)) errors[field] = message;
  }
  if (Object.keys(errors).length) throw new MetafieldFieldError(errors);

  const displayKey = definition.displayNameKey ?? definition.fieldDefinitions[0]?.key ?? null;
  const displayName = (displayKey ? fields[displayKey] : "")?.slice(0, 255) || `${definition.name} entry`;
  const handle = handleFrom(input.handle || displayName) || `entry-${Date.now().toString(36)}`;

  try {
    const saved = entryId
      ? await db.metaobject.update({ where: { id: entryId }, data: { handle, displayName, fields, publishStatus: input.publishStatus } })
      : await db.metaobject.create({ data: { storeId, definitionId, handle, displayName, fields, publishStatus: input.publishStatus, createdByUserId: actorUserId(actor) } });
    invalidate(metaobjectsTag(storeId));
    return { id: saved.id, handle: saved.handle };
  } catch (e) {
    if (prismaCode(e) === "P2002") throw new MetafieldFieldError({ handle: "An entry with this handle already exists" });
    throw e;
  }
}

export async function deleteMetaobject(storeId: string, id: string) {
  const entry = await db.metaobject.findFirst({ where: { id, storeId }, select: { id: true, displayName: true } });
  if (!entry) throw new UserError("Entry not found");
  await db.$transaction(async (tx) => {
    await removeEntryReferences(tx, storeId, id);
    await tx.metaobject.delete({ where: { id } });
  });
  invalidate(metaobjectsTag(storeId));
  return { displayName: entry.displayName };
}
