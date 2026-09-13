import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { saveProduct, deleteProducts } from "@/server/modules/products";
import { saveCollection } from "@/server/modules/collections";
import type { ProductInput, VariantInput } from "@/lib/schemas/product";
import { createTestStore } from "../support/fixtures";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore();
});
afterAll(async () => {
  await ctx.cleanup();
});

const variant = (over: Partial<VariantInput> = {}): VariantInput => ({
  optionValues: [],
  price: 2500,
  compareAtPrice: null,
  unitCost: null,
  sku: null,
  barcode: null,
  taxable: true,
  inventoryPolicy: "DENY",
  tracked: true,
  requiresShipping: true,
  weightGrams: 200,
  weightUnit: "GRAMS",
  mediaFileId: null,
  inventory: [],
  ...over,
});

const product = (over: Partial<ProductInput> = {}): ProductInput => ({
  title: "Cotton Tee",
  handle: "",
  descriptionHtml: "<p>Soft</p><script>alert(1)</script>",
  status: "ACTIVE",
  vendor: "Acme",
  productType: "Shirts",
  tags: [],
  seoTitle: null,
  seoDescription: null,
  templateSuffix: null,
  options: [],
  variants: [variant()],
  mediaFileIds: [],
  collectionIds: [],
  ...over,
});

const load = (id: string) =>
  db.product.findUniqueOrThrow({
    where: { id },
    include: {
      variants: { orderBy: { position: "asc" }, include: { inventoryItem: { include: { inventoryLevels: true } } } },
      options: { orderBy: { position: "asc" }, include: { optionValues: { orderBy: { position: "asc" } } } },
    },
  });

describe("saveProduct", () => {
  it("creates a single-variant product, sanitizes HTML and sets stock", async () => {
    const { id } = await saveProduct(ctx.store.id, null, product({ variants: [variant({ inventory: [{ locationId: ctx.location.id, available: 7 }] })] }));
    const p = await load(id);
    expect(p.handle).toBe("cotton-tee");
    expect(p.descriptionHtml).toBe("<p>Soft</p>");
    expect(p.publishedAt).not.toBeNull();
    expect(p.variants).toHaveLength(1);
    expect(p.variants[0].title).toBe("Default Title");
    expect(p.variants[0].inventoryItem.inventoryLevels[0].available).toBe(7);
    const ledger = await db.inventoryAdjustment.findMany({ where: { inventoryItemId: p.variants[0].inventoryItemId } });
    expect(ledger.map((l) => [l.name, l.delta, l.quantityAfterChange])).toEqual([["AVAILABLE", 7, 7]]);
  });

  it("gives duplicate titles unique handles", async () => {
    const { handle } = await saveProduct(ctx.store.id, null, product());
    expect(handle).toBe("cotton-tee-2");
  });

  it("adds options, renames a value keeping the variant, and removes a value", async () => {
    const { id } = await saveProduct(ctx.store.id, null, product({ title: "Hoodie" }));
    const options = [
      { name: "Size", values: [{ name: "S" }, { name: "M" }] },
      { name: "Color", values: [{ name: "Red" }] },
    ];
    await saveProduct(ctx.store.id, id, product({
      title: "Hoodie",
      options,
      variants: [variant({ optionValues: ["S", "Red"], price: 4000, inventory: [{ locationId: ctx.location.id, available: 3 }] }), variant({ optionValues: ["M", "Red"], price: 4200 })],
    }));
    let p = await load(id);
    expect(p.variants.map((v) => [v.title, v.price])).toEqual([["S / Red", 4000], ["M / Red", 4200]]);
    const small = p.variants[0];

    // rename S → Small (client sends ids), keep M
    const opt = p.options[0];
    await saveProduct(ctx.store.id, id, product({
      title: "Hoodie",
      options: [
        { id: opt.id, name: "Size", values: [{ id: opt.optionValues[0].id, name: "Small" }, { id: opt.optionValues[1].id, name: "M" }] },
        { id: p.options[1].id, name: "Color", values: [{ id: p.options[1].optionValues[0].id, name: "Red" }] },
      ],
      variants: [variant({ id: small.id, optionValues: ["Small", "Red"], price: 4000 }), variant({ id: p.variants[1].id, optionValues: ["M", "Red"], price: 4200 })],
    }));
    p = await load(id);
    expect(p.variants[0].id).toBe(small.id);
    expect(p.variants[0].title).toBe("Small / Red");
    expect(p.variants[0].inventoryItem.inventoryLevels[0].available).toBe(3);

    // remove M: its variant and inventory item disappear
    const removed = p.variants[1];
    await saveProduct(ctx.store.id, id, product({
      title: "Hoodie",
      options: [{ name: "Size", values: [{ name: "Small" }] }, { name: "Color", values: [{ name: "Red" }] }],
      variants: [variant({ id: small.id, optionValues: ["Small", "Red"], price: 4000 })],
    }));
    p = await load(id);
    expect(p.variants.map((v) => v.title)).toEqual(["Small / Red"]);
    expect(await db.inventoryItem.findUnique({ where: { id: removed.inventoryItemId } })).toBeNull();
  });

  it("maintains smart and manual collection membership", async () => {
    const smart = await saveCollection(ctx.store.id, null, { title: "Summer", type: "SMART", rules: [{ column: "TAG", relation: "EQUALS", condition: "summer" }], appliedDisjunctively: false });
    const manual = await saveCollection(ctx.store.id, null, { title: "Staff picks", type: "CUSTOM" });

    const { id } = await saveProduct(ctx.store.id, null, product({ title: "Sandals", tags: ["Summer"], collectionIds: [manual.id] }));
    const members = async (cid: string) => (await db.collectionProduct.findMany({ where: { collectionId: cid } })).map((m) => m.productId);
    expect(await members(smart.id)).toContain(id);
    expect(await members(manual.id)).toEqual([id]);
    expect((await db.collection.findUniqueOrThrow({ where: { id: smart.id } })).productsCount).toBeGreaterThan(0);

    await saveProduct(ctx.store.id, id, product({ title: "Sandals", tags: [], collectionIds: [] }));
    expect(await members(smart.id)).not.toContain(id);
    expect(await members(manual.id)).toEqual([]);
    expect((await db.collection.findUniqueOrThrow({ where: { id: manual.id } })).productsCount).toBe(0);
  });

  it("deletes products together with their inventory items", async () => {
    const { id } = await saveProduct(ctx.store.id, null, product({ title: "Temp" }));
    const itemId = (await load(id)).variants[0].inventoryItemId;
    await deleteProducts(ctx.store.id, [id]);
    expect(await db.product.findUnique({ where: { id } })).toBeNull();
    expect(await db.inventoryItem.findUnique({ where: { id: itemId } })).toBeNull();
  });

  it("refuses to touch another store's product", async () => {
    const other = await createTestStore("Other");
    try {
      const { id } = await saveProduct(other.store.id, null, product({ title: "Theirs" }));
      await expect(saveProduct(ctx.store.id, id, product({ title: "Hijack" }))).rejects.toThrow("Product not found");
    } finally {
      await other.cleanup();
    }
  });
});
