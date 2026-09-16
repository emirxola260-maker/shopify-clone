import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import type { ReferenceTarget } from "@/lib/metafields/types";

type Client = Prisma.TransactionClient | typeof db;

/** What a reference picker and a reference value show for one referenced item. */
export type ReferenceItem = { id: string; label: string; detail: string | null; imageUrl: string | null };

/** A referenced item as found by the service, with what reference validations look at. */
export type FoundReference = ReferenceItem & { metaobjectDefinitionId?: string; fileType?: string };

const SEARCH_TAKE = 20;

const customerName = (c: { firstName: string | null; lastName: string | null; email: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "Unnamed customer";
const productStatus = (status: string) => (status === "DRAFT" ? "Draft" : status === "ARCHIVED" ? "Archived" : null);
const variantLabel = (productTitle: string, variantTitle: string) => (variantTitle && variantTitle !== "Default Title" ? `${productTitle} - ${variantTitle}` : productTitle);
const fileKind = (t: string) => (t === "IMAGE" ? "Image" : t === "VIDEO" ? "Video" : t === "EXTERNAL_VIDEO" ? "External video" : "3D model");

const productSelect = { id: true, title: true, status: true, media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } } } as const;
const variantSelect = {
  id: true,
  title: true,
  sku: true,
  media: { select: { mediaFile: { select: { url: true } } } },
  product: { select: { title: true, media: { take: 1, orderBy: { position: "asc" }, select: { mediaFile: { select: { url: true } } } } } },
} as const;
const collectionSelect = { id: true, title: true, productsCount: true, image: { select: { url: true } } } as const;
const customerSelect = { id: true, firstName: true, lastName: true, email: true } as const;
const fileSelect = { id: true, filename: true, url: true, mediaContentType: true } as const;
const metaobjectSelect = { id: true, displayName: true, handle: true, definitionId: true, definition: { select: { name: true } } } as const;

type ProductRow = Prisma.ProductGetPayload<{ select: typeof productSelect }>;
type VariantRow = Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>;
type CollectionRow = Prisma.CollectionGetPayload<{ select: typeof collectionSelect }>;
type CustomerRow = Prisma.CustomerGetPayload<{ select: typeof customerSelect }>;
type FileRow = Prisma.MediaFileGetPayload<{ select: typeof fileSelect }>;
type MetaobjectRow = Prisma.MetaobjectGetPayload<{ select: typeof metaobjectSelect }>;

const fromProduct = (p: ProductRow): FoundReference => ({ id: p.id, label: p.title, detail: productStatus(p.status), imageUrl: p.media[0]?.mediaFile.url ?? null });
const fromVariant = (v: VariantRow): FoundReference => ({
  id: v.id,
  label: variantLabel(v.product.title, v.title),
  detail: v.sku ? `SKU: ${v.sku}` : null,
  imageUrl: v.media?.mediaFile.url ?? v.product.media[0]?.mediaFile.url ?? null,
});
const fromCollection = (c: CollectionRow): FoundReference => ({ id: c.id, label: c.title, detail: `${c.productsCount} product${c.productsCount === 1 ? "" : "s"}`, imageUrl: c.image?.url ?? null });
const fromCustomer = (c: CustomerRow): FoundReference => ({ id: c.id, label: customerName(c), detail: c.email, imageUrl: null });
const fromFile = (f: FileRow): FoundReference => ({ id: f.id, label: f.filename, detail: fileKind(f.mediaContentType), imageUrl: f.mediaContentType === "IMAGE" ? f.url : null, fileType: f.mediaContentType });
const fromMetaobject = (m: MetaobjectRow): FoundReference => ({ id: m.id, label: m.displayName || m.handle, detail: m.definition.name, imageUrl: null, metaobjectDefinitionId: m.definitionId });

/** Look up referenced items by id, only within this store. Missing ids are simply absent. */
export async function findReferences(client: Client, storeId: string, target: ReferenceTarget, ids: string[]): Promise<Map<string, FoundReference>> {
  const unique = [...new Set(ids)].slice(0, 1000);
  const out = new Map<string, FoundReference>();
  if (!unique.length) return out;
  const where = { storeId, id: { in: unique } };
  const add = (item: FoundReference) => out.set(item.id, item);
  switch (target) {
    case "product":
      (await client.product.findMany({ where, select: productSelect })).map(fromProduct).forEach(add);
      break;
    case "variant":
      (await client.productVariant.findMany({ where, select: variantSelect })).map(fromVariant).forEach(add);
      break;
    case "collection":
      (await client.collection.findMany({ where, select: collectionSelect })).map(fromCollection).forEach(add);
      break;
    case "customer":
      (await client.customer.findMany({ where, select: customerSelect })).map(fromCustomer).forEach(add);
      break;
    case "file":
      (await client.mediaFile.findMany({ where, select: fileSelect })).map(fromFile).forEach(add);
      break;
    case "metaobject":
      (await client.metaobject.findMany({ where, select: metaobjectSelect })).map(fromMetaobject).forEach(add);
      break;
    case "page":
      // the app has no online store pages yet: nothing can be referenced
      break;
  }
  return out;
}

/** Search for the reference picker (store-scoped, at most 20 results). */
export async function searchReferences(
  storeId: string,
  target: ReferenceTarget,
  query: string,
  opts: { metaobjectDefinitionId?: string | null; fileTypes?: string[] | null } = {},
): Promise<ReferenceItem[]> {
  const q = query.trim().slice(0, 100);
  const like = { contains: q, mode: "insensitive" as const };
  const strip = ({ id, label, detail, imageUrl }: FoundReference): ReferenceItem => ({ id, label, detail, imageUrl });
  switch (target) {
    case "product": {
      const rows = await db.product.findMany({ where: { storeId, ...(q ? { title: like } : {}) }, orderBy: { title: "asc" }, take: SEARCH_TAKE, select: productSelect });
      return rows.map(fromProduct).map(strip);
    }
    case "variant": {
      const rows = await db.productVariant.findMany({
        where: { storeId, ...(q ? { OR: [{ product: { title: like } }, { sku: like }, { title: like }] } : {}) },
        orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
        take: SEARCH_TAKE,
        select: variantSelect,
      });
      return rows.map(fromVariant).map(strip);
    }
    case "collection": {
      const rows = await db.collection.findMany({ where: { storeId, ...(q ? { title: like } : {}) }, orderBy: { title: "asc" }, take: SEARCH_TAKE, select: collectionSelect });
      return rows.map(fromCollection).map(strip);
    }
    case "customer": {
      const rows = await db.customer.findMany({
        where: { storeId, ...(q ? { OR: [{ firstName: like }, { lastName: like }, { email: like }] } : {}) },
        orderBy: { updatedAt: "desc" },
        take: SEARCH_TAKE,
        select: customerSelect,
      });
      return rows.map(fromCustomer).map(strip);
    }
    case "file": {
      const kinds = opts.fileTypes?.length ? opts.fileTypes : null;
      const rows = await db.mediaFile.findMany({
        where: {
          storeId,
          ...(kinds ? { mediaContentType: { in: kinds as ("IMAGE" | "VIDEO")[] } } : {}),
          ...(q ? { OR: [{ filename: like }, { alt: like }] } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: SEARCH_TAKE,
        select: fileSelect,
      });
      return rows.map(fromFile).map(strip);
    }
    case "metaobject": {
      const rows = await db.metaobject.findMany({
        where: {
          storeId,
          ...(opts.metaobjectDefinitionId ? { definitionId: opts.metaobjectDefinitionId } : {}),
          ...(q ? { OR: [{ displayName: like }, { handle: like }] } : {}),
        },
        orderBy: { displayName: "asc" },
        take: SEARCH_TAKE,
        select: metaobjectSelect,
      });
      return rows.map(fromMetaobject).map(strip);
    }
    case "page":
      return [];
  }
}

/** Labels for the referenced ids of a set of values, grouped by target. Unknown ids are left out. */
export async function referenceLabels(storeId: string, byTarget: Partial<Record<ReferenceTarget, string[]>>): Promise<Record<string, ReferenceItem>> {
  const entries = Object.entries(byTarget) as [ReferenceTarget, string[]][];
  const maps = await Promise.all(entries.map(([target, ids]) => findReferences(db, storeId, target, ids)));
  const out: Record<string, ReferenceItem> = {};
  for (const map of maps) for (const [id, { label, detail, imageUrl }] of map) out[id] = { id, label, detail, imageUrl };
  return out;
}
