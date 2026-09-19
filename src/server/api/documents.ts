import * as z from "zod";
import { productInputSchema } from "@/lib/schemas/product";
import { collectionInputSchema } from "@/lib/schemas/collection";
import { assertCompleteDocument } from "./http";

/**
 * PUT on a product or a collection is a *replace*, because saveProduct and saveCollection are
 * productSet-shaped: they write every field they are given, every time.
 *
 * That makes a partial body dangerous in a way zod alone cannot catch — most of these fields carry
 * defaults, so `{ title, status, options, variants }` would validate and then blank the description,
 * vendor, type, tags and SEO, and an omitted handle would be recomputed from the title, silently
 * changing the product's public URL. So the keys are checked for *presence* first: send back the
 * whole document GET returned, or get a 422 naming what is missing.
 */

const PRODUCT_DOCUMENT_KEYS = [
  "title",
  "handle",
  "descriptionHtml",
  "status",
  "vendor",
  "productType",
  "tags",
  "seoTitle",
  "seoDescription",
  "templateSuffix",
  "options",
  "variants",
  "mediaFileIds",
  "collectionIds",
] as const;

const COLLECTION_DOCUMENT_KEYS = [
  "title",
  "handle",
  "descriptionHtml",
  "imageFileId",
  "sortOrder",
  "templateSuffix",
  "seoTitle",
  "seoDescription",
  "published",
  "type",
  "appliedDisjunctively",
  "rules",
  "productIds",
] as const;

/**
 * How many products a collection document can carry, mirroring `collectionInputSchema.productIds`'
 * own `.max(5000)` — the ceiling on the way back in, now that GET reads every membership row of a
 * *manual* collection through getCollectionDocument instead of the editor's first 250. One longer
 * than this still cannot be replaced faithfully, because the document that came out could not be
 * parsed back in while saveCollection deletes every product the document leaves out, so PUT refuses
 * instead — and refuses on the collection's own `productsCount`, before the body is parsed, so the
 * refusal a round-tripping client meets says that rather than "array too big". The two numbers are
 * pinned to each other in tests/integration/api-tokens.test.ts.
 */
export const COLLECTION_DOCUMENT_PRODUCT_LIMIT = 5000;

export function parseProductDocument(body: unknown): z.infer<typeof productInputSchema> {
  return productInputSchema.parse(assertCompleteDocument(body, PRODUCT_DOCUMENT_KEYS));
}

export function parseCollectionDocument(body: unknown): z.infer<typeof collectionInputSchema> {
  return collectionInputSchema.parse(assertCompleteDocument(body, COLLECTION_DOCUMENT_KEYS));
}

/** POST is a create, where a default can only fill a blank, so it parses the schema as it stands. */
export { PRODUCT_DOCUMENT_KEYS, COLLECTION_DOCUMENT_KEYS };
