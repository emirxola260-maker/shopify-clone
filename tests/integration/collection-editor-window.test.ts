import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { COLLECTION_EDITOR_WINDOW, getCollectionForEdit, saveCollection } from "@/server/modules/collections";
import { createTestStore } from "../support/fixtures";

/*
 * The admin's collection editor loads a window of a long manual collection and saves what it loaded.
 * A save that reads "not in the list" as "removed" drops every product past the window, with nothing on
 * the screen saying so. These cases save exactly the way the editor's action does.
 */

let ctx: Awaited<ReturnType<typeof createTestStore>>;
beforeAll(async () => {
  ctx = await createTestStore();
});
afterAll(async () => {
  await ctx.cleanup();
});

const OVER = 10;

async function makeBareProducts(count: number, prefix: string) {
  const ids = Array.from({ length: count }, () => randomUUID());
  await db.product.createMany({
    data: ids.map((id, i) => ({ id, storeId: ctx.store.id, title: `${prefix} ${i}`, handle: `${prefix}-${i}`, status: "ACTIVE" as const })),
  });
  return ids;
}

/** A manual collection longer than the editor's window, written through the whole-list contract. */
async function longCollection(prefix: string) {
  const productIds = await makeBareProducts(COLLECTION_EDITOR_WINDOW + OVER, prefix);
  const { id } = await saveCollection(ctx.store.id, null, { title: `Long ${prefix}`, type: "CUSTOM", productIds });
  return { id, productIds };
}

const membership = async (collectionId: string) =>
  (await db.collectionProduct.findMany({ where: { collectionId }, select: { productId: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] })).map((r) => r.productId);

const editorSave = (collectionId: string, input: NonNullable<Awaited<ReturnType<typeof getCollectionForEdit>>>["input"]) =>
  saveCollection(ctx.store.id, collectionId, input, null, { seenWindow: COLLECTION_EDITOR_WINDOW });

describe("the collection editor saves a window, not the whole collection", () => {
  it("keeps the products it never loaded when nothing was changed", async () => {
    const { id, productIds } = await longCollection(`keep-${randomUUID().slice(0, 8)}`);
    const edit = (await getCollectionForEdit(ctx.store.id, id))!;
    expect(edit.input.productIds).toHaveLength(COLLECTION_EDITOR_WINDOW);
    expect(edit.productsCount).toBe(COLLECTION_EDITOR_WINDOW + OVER);

    await editorSave(id, { ...edit.input, title: "Renamed, nothing else" });

    expect(await membership(id)).toEqual(productIds);
    expect((await db.collection.findUniqueOrThrow({ where: { id } })).productsCount).toBe(COLLECTION_EDITOR_WINDOW + OVER);
  });

  it("removes what the merchant removed, reorders what they reordered, and leaves the rest after them", async () => {
    const { id, productIds } = await longCollection(`edit-${randomUUID().slice(0, 8)}`);
    const edit = (await getCollectionForEdit(ctx.store.id, id))!;
    const [first, second, ...rest] = edit.input.productIds;
    // drop the first product, move the second to the end of the window
    await editorSave(id, { ...edit.input, productIds: [...rest, second] });

    const after = await membership(id);
    expect(after).not.toContain(first);
    expect(after).toHaveLength(COLLECTION_EDITOR_WINDOW + OVER - 1);
    expect(after.slice(0, COLLECTION_EDITOR_WINDOW - 1)).toEqual([...rest, second]);
    expect(after.slice(COLLECTION_EDITOR_WINDOW - 1)).toEqual(productIds.slice(COLLECTION_EDITOR_WINDOW));
  });

  it("does not double a product the merchant picked that was already past the window", async () => {
    const { id, productIds } = await longCollection(`pick-${randomUUID().slice(0, 8)}`);
    const edit = (await getCollectionForEdit(ctx.store.id, id))!;
    const fromTheTail = productIds[COLLECTION_EDITOR_WINDOW + 3];
    await editorSave(id, { ...edit.input, productIds: [fromTheTail, ...edit.input.productIds] });

    const after = await membership(id);
    expect(after).toHaveLength(COLLECTION_EDITOR_WINDOW + OVER);
    expect(after[0]).toBe(fromTheTail);
    expect(after.filter((p) => p === fromTheTail)).toHaveLength(1);
  });

  it("still treats the list as the whole truth when no window is named, which is the API's contract", async () => {
    const { id } = await longCollection(`api-${randomUUID().slice(0, 8)}`);
    const edit = (await getCollectionForEdit(ctx.store.id, id))!;
    await saveCollection(ctx.store.id, id, edit.input);
    expect(await membership(id)).toEqual(edit.input.productIds);
  });
});
