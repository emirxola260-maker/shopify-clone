import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { saveProduct, deleteProducts } from "@/server/modules/products";
import { saveCollection, deleteCollections } from "@/server/modules/collections";
import { deleteDraftOrders } from "@/server/modules/draft-orders";
import { deleteDiscounts } from "@/server/modules/discounts";
import { createDefinition } from "@/server/modules/metafields/definitions";
import { setOwnerMetafields } from "@/server/modules/metafields/values";
import { definitionInputSchema } from "@/lib/metafields/schemas";
import type { OwnerType } from "@/lib/metafields/owners";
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

/**
 * Metafields have a polymorphic owner and therefore no foreign key, so nothing in the database can
 * cascade them away: the rule is stated in the schema ("deleting an owner removes its metafields in
 * the same service call") and has to be kept by hand, in each service that deletes an owner.
 *
 * These cases exist because the rule was stated and not kept — `deleteOwnerMetafields` had no
 * callers at all. They also pin the *other* half of the decision: Event rows are deliberately left
 * behind. The activity log is a record of what someone did, and a deletion is the most worth
 * keeping of all; the customer path sweeps its events for a different reason (personal data), not
 * because an audit trail should follow its subject.
 */
describe("metafields are deleted with their owner", () => {
  let definitions = 0;

  /** A definition per case, so no two cases race on the same namespace.key. */
  async function defineOn(ownerType: OwnerType) {
    const key = `care_${(definitions += 1)}`;
    await createDefinition(ctx.store.id, ownerType, definitionInputSchema.parse({ name: `Care ${definitions}`, namespace: "custom", key, type: "single_line_text_field" }));
    return key;
  }

  async function setValue(ownerType: OwnerType, ownerId: string, key: string) {
    await setOwnerMetafields(ctx.store.id, ownerType, ownerId, [{ namespace: "custom", key, value: "Machine wash cold" }]);
  }

  const countFor = (ownerType: OwnerType, ownerId: string) => db.metafield.count({ where: { storeId: ctx.store.id, ownerType, ownerId } });

  it("takes a product's metafields, and its variants', with it — and leaves the activity log standing", async () => {
    const { id } = await saveProduct(ctx.store.id, null, product({ title: "Metafielded tee" }));
    const variantId = (await load(id)).variants[0].id;
    await setValue("PRODUCT", id, await defineOn("PRODUCT"));
    await setValue("PRODUCTVARIANT", variantId, await defineOn("PRODUCTVARIANT"));
    expect(await countFor("PRODUCT", id)).toBe(1);
    expect(await countFor("PRODUCTVARIANT", variantId)).toBe(1);

    await deleteProducts(ctx.store.id, [id]);

    expect(await countFor("PRODUCT", id)).toBe(0);
    expect(await countFor("PRODUCTVARIANT", variantId)).toBe(0);
    // the definition itself is store-level and survives its values
    expect(await db.metafieldDefinition.count({ where: { storeId: ctx.store.id, ownerType: "PRODUCT" } })).toBeGreaterThan(0);
    // deliberate: the "was deleted" entry is exactly the one a merchant comes to the log to find
    expect(await db.event.count({ where: { storeId: ctx.store.id, subjectType: "PRODUCT", subjectId: id } })).toBeGreaterThan(0);
  });

  /**
   * Deleting the product is not how a variant usually dies — editing the product and removing one
   * is, and that path deletes the variant row and its inventory item in the same transaction. The
   * metafields have to go with them: nothing cascades a polymorphic owner, no job sweeps orphans,
   * and once the variant id is gone nothing could ever find them again.
   */
  it("takes a removed variant's metafields with it when the product is saved without it", async () => {
    const twoVariants = (ids: { size: string; value: string }[] | null) =>
      product({
        title: "Metafielded hoodie",
        options: ids
          ? [{ id: ids[0].size, name: "Size", values: [{ id: ids[0].value, name: "S" }] }]
          : [{ name: "Size", values: [{ name: "S" }, { name: "M" }] }],
        variants: ids ? [variant({ optionValues: ["S"] })] : [variant({ optionValues: ["S"] }), variant({ optionValues: ["M"] })],
      });

    const { id } = await saveProduct(ctx.store.id, null, twoVariants(null));
    const before = await load(id);
    const doomed = before.variants.find((v) => v.title === "M")!;
    await setValue("PRODUCTVARIANT", doomed.id, await defineOn("PRODUCTVARIANT"));
    expect(await countFor("PRODUCTVARIANT", doomed.id)).toBe(1);

    const option = before.options[0];
    await saveProduct(ctx.store.id, id, twoVariants([{ size: option.id, value: option.optionValues.find((v) => v.name === "S")!.id }]));

    expect((await load(id)).variants.map((v) => v.title)).toEqual(["S"]);
    expect(await db.productVariant.findUnique({ where: { id: doomed.id } })).toBeNull();
    expect(await countFor("PRODUCTVARIANT", doomed.id)).toBe(0);
  });

  it("takes a collection's metafields with it", async () => {
    const { id } = await saveCollection(ctx.store.id, null, { title: "Metafielded picks", type: "CUSTOM" });
    await setValue("COLLECTION", id, await defineOn("COLLECTION"));
    expect(await countFor("COLLECTION", id)).toBe(1);

    await deleteCollections(ctx.store.id, [id]);

    expect(await countFor("COLLECTION", id)).toBe(0);
    expect(await db.event.count({ where: { storeId: ctx.store.id, subjectType: "COLLECTION", subjectId: id } })).toBeGreaterThan(0);
  });

  /**
   * Neither of these owners has a metafield card in the admin today, but both accept values through
   * `ownerTypeSchema` and both have a delete — which is the whole shape of the bug, so they are
   * covered before someone mounts the card and discovers the leak in production.
   */
  it("takes a draft order's and a discount's metafields with them", async () => {
    const draft = await db.draftOrder.create({ data: { storeId: ctx.store.id, number: 9001, name: "#D9001", currencyCode: "USD" }, select: { id: true } });
    const discount = await db.discount.create({
      data: { storeId: ctx.store.id, title: "Metafielded discount", method: "AUTOMATIC", type: "BASIC", discountClass: "ORDER" },
      select: { id: true },
    });
    await setValue("DRAFTORDER", draft.id, await defineOn("DRAFTORDER"));
    await setValue("DISCOUNT", discount.id, await defineOn("DISCOUNT"));
    expect(await countFor("DRAFTORDER", draft.id)).toBe(1);
    expect(await countFor("DISCOUNT", discount.id)).toBe(1);

    expect(await deleteDraftOrders(ctx.store.id, [draft.id])).toBe(1);
    await deleteDiscounts(ctx.store.id, [discount.id]);

    expect(await countFor("DRAFTORDER", draft.id)).toBe(0);
    expect(await countFor("DISCOUNT", discount.id)).toBe(0);
  });

  it("leaves another store's identically-named metafields alone", async () => {
    const other = await createTestStore("Metafield neighbour");
    try {
      const mine = await saveCollection(ctx.store.id, null, { title: "Shared name", type: "CUSTOM" });
      const theirs = await saveCollection(other.store.id, null, { title: "Shared name", type: "CUSTOM" });
      const key = await defineOn("COLLECTION");
      await createDefinition(other.store.id, "COLLECTION", definitionInputSchema.parse({ name: "Care", namespace: "custom", key, type: "single_line_text_field" }));
      await setValue("COLLECTION", mine.id, key);
      await setOwnerMetafields(other.store.id, "COLLECTION", theirs.id, [{ namespace: "custom", key, value: "Theirs" }]);

      await deleteCollections(ctx.store.id, [mine.id]);

      expect(await countFor("COLLECTION", mine.id)).toBe(0);
      expect(await db.metafield.count({ where: { storeId: other.store.id, ownerType: "COLLECTION", ownerId: theirs.id } })).toBe(1);
    } finally {
      await other.cleanup();
    }
  });
});
