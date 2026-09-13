"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { addProductTags, deleteProducts, removeProductTags, saveProduct, setProductsStatus } from "@/server/modules/products";
import { searchProductsLite } from "@/server/modules/collections";
import { productInputSchema } from "@/lib/schemas/product";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

const ids = z.array(z.string().min(1)).min(1).max(500);

export async function saveProductAction(handle: string, productId: string | null, raw: unknown): Promise<ActionResult<{ id: string; handle: string }>> {
  const parsed = parseInput(productInputSchema, raw);
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return saveProduct(store.id, productId, parsed.data, session.user.id);
  });
}

export async function setProductsStatusAction(handle: string, productIds: string[], status: "ACTIVE" | "DRAFT" | "ARCHIVED"): Promise<ActionResult<number>> {
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return setProductsStatus(store.id, ids.parse(productIds), z.enum(["ACTIVE", "DRAFT", "ARCHIVED"]).parse(status), session.user.id);
  });
}

export async function deleteProductsAction(handle: string, productIds: string[]): Promise<ActionResult<number>> {
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return deleteProducts(store.id, ids.parse(productIds), session.user.id);
  });
}

const tagList = z.array(z.string().trim().min(1).max(255)).min(1).max(50);

export async function addTagsAction(handle: string, productIds: string[], tags: string[]): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { products: ["write"] });
    await addProductTags(store.id, ids.parse(productIds), tagList.parse(tags));
  });
}

export async function removeTagsAction(handle: string, productIds: string[], tags: string[]): Promise<ActionResult<void>> {
  return guarded(async () => {
    const { store } = await requireStore(handle, { products: ["write"] });
    await removeProductTags(store.id, ids.parse(productIds), tagList.parse(tags));
  });
}

export async function searchProductsAction(handle: string, q: string) {
  const { store } = await requireStore(handle, { products: ["read"] });
  return searchProductsLite(store.id, String(q).slice(0, 100), 30);
}
