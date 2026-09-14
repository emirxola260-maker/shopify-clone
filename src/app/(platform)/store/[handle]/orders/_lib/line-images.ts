import "server-only";
import { db } from "@/server/db";

type ImageSource = { id: string; imageUrl: string | null; variantId: string | null; productId: string | null };
type Media = { alt: string | null; mediaFile: { url: string; alt: string | null } } | null;
export type LineImage = { url: string; alt: string | null };

/**
 * Thumbnail per order line (keyed by the given id): the snapshot taken at checkout, else the
 * variant image, else the product's featured image. Used by the order, fulfill and refund pages so
 * a line shows the same picture everywhere. Store-scoped reads.
 */
export async function lineItemImages(storeId: string, lines: ImageSource[]): Promise<Map<string, LineImage | null>> {
  const variantIds = [...new Set(lines.flatMap((l) => (l.imageUrl || !l.variantId ? [] : [l.variantId])))];
  const productIds = [...new Set(lines.flatMap((l) => (l.imageUrl || !l.productId ? [] : [l.productId])))];
  const mediaSelect = { select: { alt: true, mediaFile: { select: { url: true, alt: true } } } } as const;
  const [variants, products] = await Promise.all([
    variantIds.length ? db.productVariant.findMany({ where: { storeId, id: { in: variantIds } }, select: { id: true, media: mediaSelect } }) : Promise.resolve([]),
    productIds.length ? db.product.findMany({ where: { storeId, id: { in: productIds } }, select: { id: true, featuredMedia: mediaSelect } }) : Promise.resolve([]),
  ]);
  const byVariant = new Map<string, Media>(variants.map((v) => [v.id, v.media]));
  const byProduct = new Map<string, Media>(products.map((p) => [p.id, p.featuredMedia]));
  return new Map(
    lines.map((l) => {
      if (l.imageUrl) return [l.id, { url: l.imageUrl, alt: null }] as const;
      const media = (l.variantId ? byVariant.get(l.variantId) : null) ?? (l.productId ? byProduct.get(l.productId) : null) ?? null;
      return [l.id, media ? { url: media.mediaFile.url, alt: media.alt ?? media.mediaFile.alt } : null] as const;
    }),
  );
}
