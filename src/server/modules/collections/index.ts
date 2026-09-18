import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate, tags } from "@/server/cache";
import { UserError } from "@/lib/action";
import { toHandle } from "@/lib/handle";
import { productMatchesRuleSet, type ProductSnapshot, type Rule } from "@/lib/catalog/collection-rules";
import { collectionInputSchema, type CollectionInput } from "@/lib/schemas/collection";
import { sanitizeRichText } from "@/server/sanitize";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { collectionPayload, deletePayload } from "@/server/modules/webhooks/payloads";
import { deleteOwnerMetafields } from "@/server/modules/metafields/owners";
import { actorEventColumns, type ActorInput } from "@/server/modules/staff/actor";

type Client = Prisma.TransactionClient | typeof db;

/** Recompute Collection.productsCount from membership rows. */
export async function refreshCollectionCounts(client: Client, collectionIds: string[]) {
  if (collectionIds.length === 0) return;
  await client.$executeRaw`UPDATE "Collection" c SET "productsCount" = (SELECT count(*)::int FROM "CollectionProduct" cp WHERE cp."collectionId" = c."id") WHERE c."id" = ANY(${collectionIds})`;
}

const snapshotSelect = {
  id: true,
  title: true,
  productType: true,
  vendor: true,
  tags: true,
  category: true,
  variants: {
    select: {
      title: true,
      price: true,
      compareAtPrice: true,
      inventoryItem: { select: { weightGrams: true, inventoryLevels: { select: { available: true } } } },
    },
  },
} satisfies Prisma.ProductSelect;

type SnapshotRow = Prisma.ProductGetPayload<{ select: typeof snapshotSelect }>;

function toSnapshot(p: SnapshotRow): ProductSnapshot {
  return {
    title: p.title,
    productType: p.productType,
    vendor: p.vendor,
    tags: p.tags,
    category: p.category,
    variants: p.variants.map((v) => ({
      title: v.title,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      weightGrams: v.inventoryItem.weightGrams,
      inventory: v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0),
    })),
  };
}

function toRules(rows: { column: string; relation: string; condition: string }[]): Rule[] {
  return rows.map((r) => ({ column: r.column as Rule["column"], relation: r.relation as Rule["relation"], condition: r.condition }));
}

/** Re-evaluate every smart collection for one product. Returns the collection ids whose membership changed. */
export async function syncSmartCollectionsForProduct(storeId: string, productId: string): Promise<string[]> {
  const smart = await db.collection.findMany({ where: { storeId, type: "SMART" }, include: { rules: true } });
  if (smart.length === 0) return [];
  const product = await db.product.findFirst({ where: { id: productId, storeId }, select: snapshotSelect });
  if (!product) return [];
  const snap = toSnapshot(product);
  const current = new Set(
    (await db.collectionProduct.findMany({ where: { productId, collection: { type: "SMART" } }, select: { collectionId: true } })).map((c) => c.collectionId),
  );
  const touched: string[] = [];
  for (const c of smart) {
    const match = productMatchesRuleSet(snap, toRules(c.rules), c.ruleSetAppliedDisjunctively);
    if (match && !current.has(c.id)) {
      await db.collectionProduct.create({ data: { storeId, collectionId: c.id, productId } });
      touched.push(c.id);
    } else if (!match && current.has(c.id)) {
      await db.collectionProduct.delete({ where: { collectionId_productId: { collectionId: c.id, productId } } });
      touched.push(c.id);
    }
  }
  await refreshCollectionCounts(db, touched);
  return touched;
}

/** Rebuild a smart collection's membership against every product in the store. */
export async function recomputeSmartCollection(storeId: string, collectionId: string) {
  const collection = await db.collection.findFirst({ where: { id: collectionId, storeId, type: "SMART" }, include: { rules: true } });
  if (!collection) return;
  const rules = toRules(collection.rules);
  const matching = new Set<string>();
  const batch = 500;
  for (let skip = 0; ; skip += batch) {
    const products = await db.product.findMany({ where: { storeId }, select: snapshotSelect, orderBy: { id: "asc" }, skip, take: batch });
    for (const p of products) if (productMatchesRuleSet(toSnapshot(p), rules, collection.ruleSetAppliedDisjunctively)) matching.add(p.id);
    if (products.length < batch) break;
  }
  const existing = new Set((await db.collectionProduct.findMany({ where: { collectionId }, select: { productId: true } })).map((c) => c.productId));
  const toAdd = [...matching].filter((id) => !existing.has(id));
  const toRemove = [...existing].filter((id) => !matching.has(id));
  const queued = await db.$transaction(async (tx) => {
    if (toRemove.length) await tx.collectionProduct.deleteMany({ where: { collectionId, productId: { in: toRemove } } });
    if (toAdd.length) await tx.collectionProduct.createMany({ data: toAdd.map((productId) => ({ storeId, collectionId, productId })), skipDuplicates: true });
    await refreshCollectionCounts(tx, [collectionId]);
    // membership is part of what an automated collection *is*, so a rebuild that changed it is an
    // update as much as editing the title is
    if (!toAdd.length && !toRemove.length) return 0;
    return emitWebhook(tx, storeId, "COLLECTIONS_UPDATE", () => collectionPayload(tx, storeId, collectionId));
  });
  kickWebhooks(queued);
}

async function uniqueCollectionHandle(tx: Prisma.TransactionClient, storeId: string, base: string, excludeId: string | null) {
  let candidate = base;
  for (let n = 2; ; n++) {
    const clash = await tx.collection.findFirst({ where: { storeId, handle: candidate, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true } });
    if (!clash) return candidate;
    candidate = `${base}-${n}`;
  }
}

export async function saveCollection(storeId: string, collectionId: string | null, raw: CollectionInput | unknown, actor: ActorInput = null) {
  const input = collectionInputSchema.parse(raw);
  const who = actorEventColumns(actor);
  const saved = await db.$transaction(
    async (tx) => {
      if (collectionId) {
        const existing = await tx.collection.findFirst({ where: { id: collectionId, storeId } });
        if (!existing) throw new UserError("Collection not found");
        if (existing.type !== input.type) throw new UserError("A collection's type can't be changed after it's created");
      }
      const handle = await uniqueCollectionHandle(tx, storeId, toHandle(input.handle || input.title) || "collection", collectionId);
      const image = input.imageFileId ? await tx.mediaFile.findFirst({ where: { id: input.imageFileId, storeId }, select: { id: true } }) : null;
      const data = {
        title: input.title,
        handle,
        descriptionHtml: sanitizeRichText(input.descriptionHtml),
        imageFileId: image?.id ?? null,
        sortOrder: input.sortOrder,
        templateSuffix: input.templateSuffix,
        seoTitle: input.seoTitle,
        seoDescription: input.seoDescription,
        ruleSetAppliedDisjunctively: input.appliedDisjunctively,
      };
      const collection = collectionId
        ? await tx.collection.update({ where: { id: collectionId }, data })
        : await tx.collection.create({ data: { storeId, type: input.type, ...data } });

      const wasPublished = Boolean(collection.publishedAt);
      if (input.published !== wasPublished) {
        await tx.collection.update({ where: { id: collection.id }, data: { publishedAt: input.published ? new Date() : null } });
      }

      if (input.type === "SMART") {
        await tx.collectionRule.deleteMany({ where: { collectionId: collection.id } });
        await tx.collectionRule.createMany({ data: input.rules.map((r, i) => ({ storeId, collectionId: collection.id, ...r, position: i })) });
      } else {
        const valid = input.productIds.length
          ? (await tx.product.findMany({ where: { storeId, id: { in: input.productIds } }, select: { id: true } })).map((p) => p.id)
          : [];
        const validSet = new Set(valid);
        const ordered = [...new Set(input.productIds)].filter((id) => validSet.has(id));
        await tx.collectionProduct.deleteMany({ where: { collectionId: collection.id, productId: { notIn: ordered } } });
        for (const [i, productId] of ordered.entries()) {
          await tx.collectionProduct.upsert({
            where: { collectionId_productId: { collectionId: collection.id, productId } },
            create: { storeId, collectionId: collection.id, productId, position: i },
            update: { position: i },
          });
        }
        await refreshCollectionCounts(tx, [collection.id]);
      }

      await tx.event.create({
        data: {
          storeId,
          subjectType: "COLLECTION",
          subjectId: collection.id,
          action: collectionId ? "update" : "create",
          message: `Collection "${collection.title}" was ${collectionId ? "updated" : "created"}`,
          userId: who.userId,
          attributeToApp: who.attributeToApp,
          appTitle: who.appTitle,
        },
      });
      const queued = await emitWebhook(tx, storeId, collectionId ? "COLLECTIONS_UPDATE" : "COLLECTIONS_CREATE", () => collectionPayload(tx, storeId, collection.id));
      return { collection, queued };
    },
    { timeout: 60_000 },
  );

  if (input.type === "SMART") await recomputeSmartCollection(storeId, saved.collection.id);
  invalidate(tags.collections(storeId), tags.collection(saved.collection.id), tags.products(storeId));
  kickWebhooks(saved.queued);
  return { id: saved.collection.id, handle: saved.collection.handle };
}

export async function deleteCollections(storeId: string, ids: string[], actor: ActorInput = null) {
  const who = actorEventColumns(actor);
  const rows = await db.collection.findMany({ where: { storeId, id: { in: ids } }, select: { id: true, title: true, handle: true } });
  const queued = await db.$transaction(async (tx) => {
    let n = 0;
    // before the delete: afterwards there is nothing left to describe the collection with
    for (const r of rows) n += await emitWebhook(tx, storeId, "COLLECTIONS_DELETE", () => deletePayload({ id: r.id, title: r.title, handle: r.handle }));
    await tx.collection.deleteMany({ where: { storeId, id: { in: rows.map((r) => r.id) } } });
    // metafields have a polymorphic owner and so no cascade; the Event rows below are kept on
    // purpose, because the activity log is a record of the deletion itself
    await deleteOwnerMetafields(tx, storeId, "COLLECTION", rows.map((r) => r.id));
    await tx.event.createMany({
      data: rows.map((r) => ({ storeId, subjectType: "COLLECTION" as const, subjectId: r.id, action: "destroy", message: `Collection "${r.title}" was deleted`, userId: who.userId, attributeToApp: who.attributeToApp, appTitle: who.appTitle })),
    });
    return n;
  });
  invalidate(tags.collections(storeId), ...ids.map(tags.collection));
  kickWebhooks(queued);
  return rows.length;
}

export async function listCollections(storeId: string, opts: { q?: string; type?: "CUSTOM" | "SMART" } = {}) {
  const q = opts.q?.trim();
  const rows = await db.collection.findMany({
    where: { storeId, ...(opts.type ? { type: opts.type } : {}), ...(q ? { title: { contains: q, mode: "insensitive" } } : {}) },
    orderBy: { title: "asc" },
    include: { image: { select: { url: true, alt: true } }, rules: { orderBy: { position: "asc" } } },
  });
  return rows.map((c) => ({
    id: c.id,
    title: c.title,
    handle: c.handle,
    type: c.type,
    productsCount: c.productsCount,
    imageUrl: c.image?.url ?? null,
    published: Boolean(c.publishedAt),
    rules: c.rules,
    appliedDisjunctively: c.ruleSetAppliedDisjunctively,
  }));
}

export async function getCollectionForEdit(storeId: string, collectionId: string) {
  const c = await db.collection.findFirst({
    where: { id: collectionId, storeId },
    include: {
      image: true,
      rules: { orderBy: { position: "asc" } },
      products: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: 250,
        include: { product: { select: { id: true, title: true, status: true, featuredMedia: { select: { mediaFile: { select: { url: true } } } } } } },
      },
    },
  });
  if (!c) return null;
  const input: CollectionInput = {
    title: c.title,
    handle: c.handle,
    descriptionHtml: c.descriptionHtml,
    imageFileId: c.imageFileId,
    sortOrder: c.sortOrder,
    templateSuffix: c.templateSuffix,
    seoTitle: c.seoTitle,
    seoDescription: c.seoDescription,
    published: Boolean(c.publishedAt),
    type: c.type,
    appliedDisjunctively: c.ruleSetAppliedDisjunctively,
    rules: c.rules.map((r) => ({ column: r.column, relation: r.relation, condition: r.condition })),
    productIds: c.products.map((p) => p.productId),
  };
  return {
    id: c.id,
    input,
    productsCount: c.productsCount,
    imageUrl: c.image?.url ?? null,
    products: c.products.map((p) => ({ id: p.product.id, title: p.product.title, status: p.product.status, imageUrl: p.product.featuredMedia?.mediaFile.url ?? null })),
  };
}

/** Lightweight product search for pickers (collections, menus, discounts). */
export async function searchProductsLite(storeId: string, q: string, take = 25) {
  const rows = await db.product.findMany({
    where: { storeId, ...(q.trim() ? { title: { contains: q.trim(), mode: "insensitive" } } : {}) },
    orderBy: { title: "asc" },
    take,
    select: { id: true, title: true, status: true, featuredMedia: { select: { mediaFile: { select: { url: true } } } } },
  });
  return rows.map((p) => ({ id: p.id, title: p.title, status: p.status, imageUrl: p.featuredMedia?.mediaFile.url ?? null }));
}
