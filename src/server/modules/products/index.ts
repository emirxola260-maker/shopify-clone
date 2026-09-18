import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { invalidate, tags } from "@/server/cache";
import { UserError } from "@/lib/action";
import { toHandle } from "@/lib/handle";
import { generateCombinations, optionValuesKey, variantTitle, MAX_OPTIONS } from "@/lib/catalog/variants";
import { productInputSchema, type OptionInputWithIds, type ProductInput } from "@/lib/schemas/product";
import { sanitizeRichText } from "@/server/sanitize";
import { setAvailable, listLocations } from "@/server/modules/inventory";
import { refreshCollectionCounts, syncSmartCollectionsForProduct } from "@/server/modules/collections";
import { emitWebhook } from "@/server/modules/webhooks/emit";
import { kickWebhooks } from "@/server/modules/webhooks/kick";
import { deletePayload, productPayload } from "@/server/modules/webhooks/payloads";
import { deleteOwnerMetafields } from "@/server/modules/metafields/owners";
import { actorEventColumns, actorUserId, type ActorInput } from "@/server/modules/staff/actor";

type Tx = Prisma.TransactionClient;

/** Trim, drop empties and case-insensitive duplicates, keep ids, cap at 3 options. */
function normalizeOptionInput(options: OptionInputWithIds[]): OptionInputWithIds[] {
  const seen = new Set<string>();
  const out: OptionInputWithIds[] = [];
  for (const o of options) {
    const name = o.name.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const valueSeen = new Set<string>();
    const values = o.values
      .map((v) => ({ id: v.id, name: v.name.trim() }))
      .filter((v) => {
        if (!v.name || valueSeen.has(v.name.toLowerCase())) return false;
        valueSeen.add(v.name.toLowerCase());
        return true;
      });
    if (values.length === 0) continue;
    seen.add(name.toLowerCase());
    out.push({ id: o.id, name, values });
    if (out.length === MAX_OPTIONS) break;
  }
  return out;
}

async function uniqueProductHandle(tx: Tx, storeId: string, base: string, excludeId: string | null) {
  let candidate = base;
  for (let n = 2; ; n++) {
    const clash = await tx.product.findFirst({
      where: { storeId, handle: candidate, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true },
    });
    if (!clash) return candidate;
    candidate = `${base}-${n}`;
  }
}

function dedupeTags(list: string[]) {
  const seen = new Set<string>();
  return list
    .map((t) => t.trim())
    .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}

/**
 * Create or fully update a product from the editor state (Shopify productSet semantics):
 * options/values are matched by id then name, variants by id then option combination,
 * so renames keep prices and stock. Everything happens in one transaction.
 */
export async function saveProduct(storeId: string, productId: string | null, raw: ProductInput | unknown, actor: ActorInput = null) {
  const input = productInputSchema.parse(raw);
  // the stock the editor sets goes through the inventory ledger, which records a user and has no app column
  const userId = actorUserId(actor);
  const options = normalizeOptionInput(input.options);
  const combos = generateCombinations(options.map((o) => ({ name: o.name, values: o.values.map((v) => v.name) })));
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId }, select: { currencyCode: true } });
  const locations = await listLocations(storeId, { activeOnly: true });

  const result = await db.$transaction(
    async (tx) => {
      // ── product row ──
      const handle = await uniqueProductHandle(tx, storeId, toHandle(input.handle || input.title) || "product", productId);
      const data = {
        title: input.title,
        handle,
        descriptionHtml: sanitizeRichText(input.descriptionHtml),
        status: input.status,
        vendor: input.vendor,
        productType: input.productType,
        tags: dedupeTags(input.tags),
        seoTitle: input.seoTitle,
        seoDescription: input.seoDescription,
        templateSuffix: input.templateSuffix,
      } satisfies Prisma.ProductUpdateInput;

      let product;
      if (productId) {
        const existing = await tx.product.findFirst({ where: { id: productId, storeId } });
        if (!existing) throw new UserError("Product not found");
        product = await tx.product.update({
          where: { id: productId },
          data: { ...data, publishedAt: existing.publishedAt ?? (input.status === "ACTIVE" ? new Date() : null) },
        });
      } else {
        product = await tx.product.create({ data: { storeId, ...data, publishedAt: input.status === "ACTIVE" ? new Date() : null } });
      }
      const pid = product.id;

      // ── media (before variants, which reference ProductMedia) ──
      const files = input.mediaFileIds.length ? await tx.mediaFile.findMany({ where: { storeId, id: { in: input.mediaFileIds } }, select: { id: true } }) : [];
      const fileSet = new Set(files.map((f) => f.id));
      const mediaFileIds = [...new Set(input.mediaFileIds)].filter((id) => fileSet.has(id));
      await tx.productMedia.deleteMany({ where: { productId: pid, mediaFileId: { notIn: mediaFileIds } } });
      const productMediaIdByFile = new Map<string, string>();
      for (const [i, fileId] of mediaFileIds.entries()) {
        const pm = await tx.productMedia.upsert({
          where: { productId_mediaFileId: { productId: pid, mediaFileId: fileId } },
          create: { storeId, productId: pid, mediaFileId: fileId, position: i },
          update: { position: i },
        });
        productMediaIdByFile.set(fileId, pm.id);
      }
      await tx.product.update({ where: { id: pid }, data: { featuredMediaId: mediaFileIds.length ? productMediaIdByFile.get(mediaFileIds[0]) : null } });

      // ── options and values ──
      const existingOptions = await tx.productOption.findMany({ where: { productId: pid }, include: { optionValues: true } });
      if (existingOptions.length) {
        // move names/positions out of the way so renames and reorders never hit unique constraints
        await tx.$executeRaw`UPDATE "ProductOption" SET "name" = "id", "position" = "position" + 1000 WHERE "productId" = ${pid}`;
        await tx.$executeRaw`UPDATE "ProductOptionValue" SET "name" = "id" WHERE "optionId" IN (SELECT "id" FROM "ProductOption" WHERE "productId" = ${pid})`;
      }
      const keptOptionIds = new Set<string>();
      const optionRows: { id: string; valueIdByName: Map<string, string> }[] = [];
      for (const [i, o] of options.entries()) {
        const match =
          (o.id ? existingOptions.find((e) => e.id === o.id && !keptOptionIds.has(e.id)) : undefined) ??
          existingOptions.find((e) => !keptOptionIds.has(e.id) && e.name.toLowerCase() === o.name.toLowerCase());
        const opt = match
          ? await tx.productOption.update({ where: { id: match.id }, data: { name: o.name, position: i + 1 } })
          : await tx.productOption.create({ data: { storeId, productId: pid, name: o.name, position: i + 1 } });
        keptOptionIds.add(opt.id);

        const existingValues = match?.optionValues ?? [];
        const keptValueIds = new Set<string>();
        const valueIdByName = new Map<string, string>();
        for (const [j, v] of o.values.entries()) {
          const vm =
            (v.id ? existingValues.find((e) => e.id === v.id && !keptValueIds.has(e.id)) : undefined) ??
            existingValues.find((e) => !keptValueIds.has(e.id) && e.name.toLowerCase() === v.name.toLowerCase());
          const row = vm
            ? await tx.productOptionValue.update({ where: { id: vm.id }, data: { name: v.name, position: j + 1 } })
            : await tx.productOptionValue.create({ data: { storeId, optionId: opt.id, name: v.name, position: j + 1 } });
          keptValueIds.add(row.id);
          valueIdByName.set(v.name.toLowerCase(), row.id);
        }
        const staleValues = existingValues.filter((e) => !keptValueIds.has(e.id)).map((e) => e.id);
        if (staleValues.length) await tx.productOptionValue.deleteMany({ where: { id: { in: staleValues } } });
        optionRows.push({ id: opt.id, valueIdByName });
      }
      const staleOptions = existingOptions.filter((e) => !keptOptionIds.has(e.id)).map((e) => e.id);
      if (staleOptions.length) await tx.productOption.deleteMany({ where: { id: { in: staleOptions } } });

      // ── variants ──
      const existingVariants = await tx.productVariant.findMany({ where: { productId: pid } });
      if (existingVariants.length) {
        await tx.$executeRaw`UPDATE "ProductVariant" SET "optionValuesKey" = "id", "position" = "position" + 100000 WHERE "productId" = ${pid}`;
      }
      const existingById = new Map(existingVariants.map((v) => [v.id, v]));
      const existingByKey = new Map(existingVariants.map((v) => [v.optionValuesKey, v]));
      const inputByKey = new Map(input.variants.map((v) => [optionValuesKey(v.optionValues), v]));
      const inputById = new Map(input.variants.filter((v) => v.id).map((v) => [v.id!, v]));
      const template = input.variants[0];
      const used = new Set<string>();

      for (const [i, combo] of combos.entries()) {
        const key = optionValuesKey(combo);
        const inp = inputByKey.get(key) ?? { ...template, id: undefined, optionValues: combo };
        let existing = inp.id ? existingById.get(inp.id) : undefined;
        if (existing && used.has(existing.id)) existing = undefined;
        if (!existing) {
          const byKey = existingByKey.get(key);
          // only reuse by combination when that variant was not explicitly sent for another combination
          if (byKey && !used.has(byKey.id) && !inputById.has(byKey.id)) existing = byKey;
        }

        const itemData = {
          tracked: inp.tracked,
          requiresShipping: inp.requiresShipping,
          weightGrams: inp.weightGrams,
          weightUnit: inp.weightUnit,
          unitCost: inp.unitCost,
          unitCostCurrencyCode: inp.unitCost != null ? store.currencyCode : null,
        };
        const variantData = {
          title: variantTitle(combo),
          position: i + 1,
          price: inp.price,
          compareAtPrice: inp.compareAtPrice,
          sku: inp.sku,
          barcode: inp.barcode,
          taxable: inp.taxable,
          inventoryPolicy: inp.inventoryPolicy,
          optionValuesKey: key,
          mediaId: inp.mediaFileId ? (productMediaIdByFile.get(inp.mediaFileId) ?? null) : null,
        };

        let variant;
        if (existing) {
          used.add(existing.id);
          await tx.inventoryItem.update({ where: { id: existing.inventoryItemId }, data: itemData });
          variant = await tx.productVariant.update({ where: { id: existing.id }, data: variantData });
        } else {
          const item = await tx.inventoryItem.create({ data: { storeId, ...itemData } });
          variant = await tx.productVariant.create({ data: { storeId, productId: pid, inventoryItemId: item.id, ...variantData } });
        }

        await tx.productVariantOptionValue.deleteMany({ where: { variantId: variant.id } });
        if (combo.length) {
          await tx.productVariantOptionValue.createMany({
            data: combo.map((name, k) => ({
              storeId,
              variantId: variant.id,
              optionId: optionRows[k].id,
              optionValueId: optionRows[k].valueIdByName.get(name.toLowerCase())!,
            })),
          });
        }

        const qtyByLocation = new Map(inp.inventory.map((q) => [q.locationId, q.available]));
        for (const loc of locations) {
          const available = qtyByLocation.get(loc.id);
          if (available !== undefined) {
            await setAvailable(tx, { storeId, inventoryItemId: variant.inventoryItemId, locationId: loc.id, available, userId });
          } else if (!existing) {
            await setAvailable(tx, { storeId, inventoryItemId: variant.inventoryItemId, locationId: loc.id, available: 0, userId });
          }
        }
      }

      const stale = existingVariants.filter((v) => !used.has(v.id));
      if (stale.length) {
        await tx.productVariant.deleteMany({ where: { id: { in: stale.map((v) => v.id) } } });
        await tx.inventoryItem.deleteMany({ where: { id: { in: stale.map((v) => v.inventoryItemId) } } });
        // removing a variant by editing the product is the common way a variant dies; metafields have
        // a polymorphic owner and so no cascade, and this is the same service call the delete path
        // sweeps them in
        await deleteOwnerMetafields(tx, storeId, "PRODUCTVARIANT", stale.map((v) => v.id));
      }

      // ── manual collections ──
      const manual = input.collectionIds.length
        ? await tx.collection.findMany({ where: { storeId, type: "CUSTOM", id: { in: input.collectionIds } }, select: { id: true } })
        : [];
      const manualIds = manual.map((c) => c.id);
      const before = await tx.collectionProduct.findMany({ where: { productId: pid, collection: { type: "CUSTOM" } }, select: { collectionId: true } });
      await tx.collectionProduct.deleteMany({ where: { productId: pid, collection: { type: "CUSTOM" }, collectionId: { notIn: manualIds } } });
      for (const collectionId of manualIds) {
        const exists = await tx.collectionProduct.findUnique({ where: { collectionId_productId: { collectionId, productId: pid } } });
        if (!exists) {
          const max = await tx.collectionProduct.aggregate({ where: { collectionId }, _max: { position: true } });
          await tx.collectionProduct.create({ data: { storeId, collectionId, productId: pid, position: (max._max.position ?? -1) + 1 } });
        }
      }
      const touchedCollections = [...new Set([...before.map((b) => b.collectionId), ...manualIds])];
      await refreshCollectionCounts(tx, touchedCollections);

      await tx.event.create({
        data: {
          storeId,
          subjectType: "PRODUCT",
          subjectId: pid,
          action: productId ? "update" : "create",
          message: productId ? `Product "${product.title}" was updated` : `Product "${product.title}" was created`,
          ...actorEventColumns(actor),
        },
      });

      const queued = await emitWebhook(tx, storeId, productId ? "PRODUCTS_UPDATE" : "PRODUCTS_CREATE", () => productPayload(tx, storeId, pid));

      return { id: pid, handle, touchedCollections, queued };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );

  const smartTouched = await syncSmartCollectionsForProduct(storeId, result.id);
  invalidate(
    tags.products(storeId),
    tags.product(result.id),
    tags.collections(storeId),
    ...[...result.touchedCollections, ...smartTouched].map(tags.collection),
  );
  kickWebhooks(result.queued);
  return { id: result.id, handle: result.handle };
}

/** Editor payload: ProductInput plus display data (media urls, locations). */
export async function getProductForEdit(storeId: string, productId: string) {
  const product = await db.product.findFirst({
    where: { id: productId, storeId },
    include: {
      options: { orderBy: { position: "asc" }, include: { optionValues: { orderBy: { position: "asc" } } } },
      variants: {
        orderBy: { position: "asc" },
        include: {
          inventoryItem: { include: { inventoryLevels: true } },
          optionValues: { include: { option: true, optionValue: true } },
          media: true,
        },
      },
      media: { orderBy: { position: "asc" }, include: { mediaFile: true } },
      collections: { include: { collection: { select: { id: true, title: true, type: true } } } },
    },
  });
  if (!product) return null;

  const input: ProductInput = {
    title: product.title,
    handle: product.handle,
    descriptionHtml: product.descriptionHtml,
    status: product.status,
    vendor: product.vendor,
    productType: product.productType,
    tags: product.tags,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
    templateSuffix: product.templateSuffix,
    options: product.options.map((o) => ({ id: o.id, name: o.name, values: o.optionValues.map((v) => ({ id: v.id, name: v.name })) })),
    variants: product.variants.map((v) => {
      const byOption = new Map(v.optionValues.map((ov) => [ov.optionId, ov.optionValue.name]));
      return {
        id: v.id,
        optionValues: product.options.map((o) => byOption.get(o.id) ?? ""),
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        unitCost: v.inventoryItem.unitCost,
        sku: v.sku,
        barcode: v.barcode,
        taxable: v.taxable,
        inventoryPolicy: v.inventoryPolicy,
        tracked: v.inventoryItem.tracked,
        requiresShipping: v.inventoryItem.requiresShipping,
        weightGrams: v.inventoryItem.weightGrams,
        weightUnit: v.inventoryItem.weightUnit,
        mediaFileId: v.media?.mediaFileId ?? null,
        inventory: v.inventoryItem.inventoryLevels.map((l) => ({ locationId: l.locationId, available: l.available })),
      };
    }),
    mediaFileIds: product.media.map((m) => m.mediaFileId),
    collectionIds: product.collections.filter((c) => c.collection.type === "CUSTOM").map((c) => c.collectionId),
  };

  return {
    id: product.id,
    input,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    media: product.media.map((m) => ({ id: m.mediaFile.id, url: m.mediaFile.url, alt: m.alt ?? m.mediaFile.alt, mimeType: m.mediaFile.mimeType })),
    smartCollections: product.collections.filter((c) => c.collection.type === "SMART").map((c) => ({ id: c.collection.id, title: c.collection.title })),
  };
}

export type ProductListQuery = {
  status?: "ACTIVE" | "DRAFT" | "ARCHIVED";
  q?: string;
  vendor?: string;
  productType?: string;
  tag?: string;
  sort?: "title-asc" | "title-desc" | "created-desc" | "created-asc" | "updated-desc" | "inventory-asc" | "inventory-desc";
  page?: number;
  pageSize?: number;
};

export async function listProducts(storeId: string, query: ProductListQuery = {}) {
  const pageSize = Math.min(query.pageSize ?? 50, 250);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const where: Prisma.ProductWhereInput = {
    storeId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.vendor ? { vendor: query.vendor } : {}),
    ...(query.productType ? { productType: query.productType } : {}),
    ...(query.tag ? { tags: { has: query.tag } } : {}),
    ...(q
      ? {
          OR: [
            { title: { contains: q, mode: "insensitive" } },
            { vendor: { contains: q, mode: "insensitive" } },
            { productType: { contains: q, mode: "insensitive" } },
            { tags: { has: q } },
            { variants: { some: { sku: { contains: q, mode: "insensitive" } } } },
          ],
        }
      : {}),
  };
  const orderBy: Prisma.ProductOrderByWithRelationInput =
    query.sort === "title-desc"
      ? { title: "desc" }
      : query.sort === "created-desc"
        ? { createdAt: "desc" }
        : query.sort === "created-asc"
          ? { createdAt: "asc" }
          : query.sort === "updated-desc"
            ? { updatedAt: "desc" }
            : { title: "asc" };

  const [total, products, counts] = await Promise.all([
    db.product.count({ where }),
    db.product.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        featuredMedia: { include: { mediaFile: { select: { url: true, alt: true } } } },
        variants: { select: { id: true, inventoryItem: { select: { tracked: true, inventoryLevels: { select: { available: true } } } } } },
      },
    }),
    db.product.groupBy({ by: ["status"], where: { storeId }, _count: { _all: true } }),
  ]);

  let rows = products.map((p) => {
    const tracked = p.variants.filter((v) => v.inventoryItem.tracked);
    const inStock = tracked.reduce((sum, v) => sum + v.inventoryItem.inventoryLevels.reduce((s, l) => s + l.available, 0), 0);
    return {
      id: p.id,
      title: p.title,
      handle: p.handle,
      status: p.status,
      vendor: p.vendor,
      productType: p.productType,
      imageUrl: p.featuredMedia?.mediaFile.url ?? null,
      imageAlt: p.featuredMedia?.alt ?? p.featuredMedia?.mediaFile.alt ?? null,
      variantCount: p.variants.length,
      trackedCount: tracked.length,
      inventory: inStock,
      updatedAt: p.updatedAt,
    };
  });
  if (query.sort === "inventory-asc") rows = rows.sort((a, b) => a.inventory - b.inventory);
  if (query.sort === "inventory-desc") rows = rows.sort((a, b) => b.inventory - a.inventory);

  const statusCounts = Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Partial<Record<"ACTIVE" | "DRAFT" | "ARCHIVED", number>>;
  return { total, page, pageSize, rows, statusCounts };
}

export async function setProductsStatus(storeId: string, ids: string[], status: "ACTIVE" | "DRAFT" | "ARCHIVED", actor: ActorInput = null) {
  if (ids.length === 0) return 0;
  const who = actorEventColumns(actor);
  const now = new Date();
  const res = await db.$transaction(async (tx) => {
    const r = await tx.product.updateMany({ where: { storeId, id: { in: ids } }, data: { status } });
    if (status === "ACTIVE") await tx.product.updateMany({ where: { storeId, id: { in: ids }, publishedAt: null }, data: { publishedAt: now } });
    await tx.event.createMany({
      data: ids.map((id) => ({ storeId, subjectType: "PRODUCT" as const, subjectId: id, action: "update", message: `Status set to ${status.toLowerCase()}`, userId: who.userId, attributeToApp: who.attributeToApp, appTitle: who.appTitle })),
    });
    let queued = 0;
    for (const id of ids) queued += await emitWebhook(tx, storeId, "PRODUCTS_UPDATE", () => productPayload(tx, storeId, id));
    return { count: r.count, queued };
  });
  invalidate(tags.products(storeId), tags.collections(storeId), ...ids.map(tags.product));
  kickWebhooks(res.queued);
  return res.count;
}

export async function deleteProducts(storeId: string, ids: string[], actor: ActorInput = null) {
  if (ids.length === 0) return 0;
  const who = actorEventColumns(actor);
  const result = await db.$transaction(async (tx) => {
    const products = await tx.product.findMany({
      where: { storeId, id: { in: ids } },
      // handle as well as title: after the delete there is nothing left to describe the product with
      // variant ids as well as inventory item ids: a variant carries metafields of its own
      select: { id: true, title: true, handle: true, variants: { select: { id: true, inventoryItemId: true } }, collections: { select: { collectionId: true } } },
    });
    const itemIds = products.flatMap((p) => p.variants.map((v) => v.inventoryItemId));
    const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
    const collectionIds = [...new Set(products.flatMap((p) => p.collections.map((c) => c.collectionId)))];
    let queued = 0;
    for (const p of products) queued += await emitWebhook(tx, storeId, "PRODUCTS_DELETE", () => deletePayload({ id: p.id, title: p.title, handle: p.handle }));
    await tx.product.deleteMany({ where: { storeId, id: { in: products.map((p) => p.id) } } });
    if (itemIds.length) await tx.inventoryItem.deleteMany({ where: { id: { in: itemIds } } });
    // metafields have a polymorphic owner and so no cascade; the Event rows below are kept on
    // purpose, because the activity log is a record of the deletion itself
    await deleteOwnerMetafields(tx, storeId, "PRODUCT", products.map((p) => p.id));
    await deleteOwnerMetafields(tx, storeId, "PRODUCTVARIANT", variantIds);
    await refreshCollectionCounts(tx, collectionIds);
    await tx.event.createMany({
      data: products.map((p) => ({ storeId, subjectType: "PRODUCT" as const, subjectId: p.id, action: "destroy", message: `Product "${p.title}" was deleted`, userId: who.userId, attributeToApp: who.attributeToApp, appTitle: who.appTitle })),
    });
    return { count: products.length, queued };
  });
  invalidate(tags.products(storeId), tags.collections(storeId), ...ids.map(tags.product));
  kickWebhooks(result.queued);
  return result.count;
}

export async function addProductTags(storeId: string, ids: string[], newTags: string[]) {
  const products = await db.product.findMany({ where: { storeId, id: { in: ids } }, select: { id: true, tags: true } });
  const queued = await db.$transaction(async (tx) => {
    let n = 0;
    for (const p of products) {
      await tx.product.update({ where: { id: p.id }, data: { tags: dedupeTags([...p.tags, ...newTags]) } });
      n += await emitWebhook(tx, storeId, "PRODUCTS_UPDATE", () => productPayload(tx, storeId, p.id));
    }
    return n;
  });
  for (const p of products) await syncSmartCollectionsForProduct(storeId, p.id);
  invalidate(tags.products(storeId), tags.collections(storeId), ...ids.map(tags.product));
  kickWebhooks(queued);
}

export async function removeProductTags(storeId: string, ids: string[], removeTags: string[]) {
  const lower = new Set(removeTags.map((t) => t.toLowerCase()));
  const products = await db.product.findMany({ where: { storeId, id: { in: ids } }, select: { id: true, tags: true } });
  const queued = await db.$transaction(async (tx) => {
    let n = 0;
    for (const p of products) {
      await tx.product.update({ where: { id: p.id }, data: { tags: p.tags.filter((t) => !lower.has(t.toLowerCase())) } });
      n += await emitWebhook(tx, storeId, "PRODUCTS_UPDATE", () => productPayload(tx, storeId, p.id));
    }
    return n;
  });
  for (const p of products) await syncSmartCollectionsForProduct(storeId, p.id);
  invalidate(tags.products(storeId), tags.collections(storeId), ...ids.map(tags.product));
  kickWebhooks(queued);
}

/** Distinct values for the editor's vendor / type / tag autocompletes. */
export async function getProductFacets(storeId: string) {
  const [vendors, types, tagRows] = await Promise.all([
    db.product.findMany({ where: { storeId, vendor: { not: "" } }, distinct: ["vendor"], select: { vendor: true }, orderBy: { vendor: "asc" } }),
    db.product.findMany({ where: { storeId, productType: { not: "" } }, distinct: ["productType"], select: { productType: true }, orderBy: { productType: "asc" } }),
    db.$queryRaw<{ tag: string }[]>`SELECT DISTINCT unnest("tags") AS tag FROM "Product" WHERE "storeId" = ${storeId} ORDER BY tag LIMIT 500`,
  ]);
  return { vendors: vendors.map((v) => v.vendor), productTypes: types.map((t) => t.productType), tags: tagRows.map((t) => t.tag) };
}

/** Default editor state for a new product. */
export async function newProductInput(storeId: string): Promise<ProductInput> {
  const locations = await listLocations(storeId, { activeOnly: true });
  return {
    title: "",
    handle: "",
    descriptionHtml: "",
    status: "ACTIVE",
    vendor: "",
    productType: "",
    tags: [],
    seoTitle: null,
    seoDescription: null,
    templateSuffix: null,
    options: [],
    variants: [
      {
        optionValues: [],
        price: 0,
        compareAtPrice: null,
        unitCost: null,
        sku: null,
        barcode: null,
        taxable: true,
        inventoryPolicy: "DENY",
        tracked: true,
        requiresShipping: true,
        weightGrams: 0,
        weightUnit: "KILOGRAMS",
        mediaFileId: null,
        inventory: locations.map((l) => ({ locationId: l.id, available: 0 })),
      },
    ],
    mediaFileIds: [],
    collectionIds: [],
  };
}
