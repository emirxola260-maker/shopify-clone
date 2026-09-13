import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { deleteObject } from "@/server/storage";
import { invalidate, tags } from "@/server/cache";

export async function listFiles(storeId: string, opts: { q?: string; type?: "IMAGE" | "VIDEO"; page?: number; pageSize?: number } = {}) {
  const pageSize = opts.pageSize ?? 60;
  const page = Math.max(opts.page ?? 1, 1);
  const where: Prisma.MediaFileWhereInput = {
    storeId,
    ...(opts.type ? { mediaContentType: opts.type } : {}),
    ...(opts.q?.trim() ? { OR: [{ filename: { contains: opts.q.trim(), mode: "insensitive" } }, { alt: { contains: opts.q.trim(), mode: "insensitive" } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    db.mediaFile.count({ where }),
    db.mediaFile.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize, include: { _count: { select: { productMedia: true } } } }),
  ]);
  return {
    total,
    page,
    pageSize,
    rows: rows.map((f) => ({
      id: f.id,
      filename: f.filename,
      url: f.url,
      alt: f.alt,
      mimeType: f.mimeType,
      byteSize: f.byteSize,
      mediaContentType: f.mediaContentType,
      createdAt: f.createdAt,
      references: f._count.productMedia,
    })),
  };
}

export async function updateFileAlt(storeId: string, fileId: string, alt: string) {
  await db.mediaFile.updateMany({ where: { id: fileId, storeId }, data: { alt: alt.trim() || null } });
  invalidate(tags.products(storeId));
}

/** Delete files permanently (removes them from any product) and their stored objects. */
export async function deleteFiles(storeId: string, ids: string[]) {
  const files = await db.mediaFile.findMany({ where: { storeId, id: { in: ids } }, select: { id: true, storageKey: true, productMedia: { select: { productId: true } } } });
  await db.mediaFile.deleteMany({ where: { storeId, id: { in: files.map((f) => f.id) } } });
  await Promise.allSettled(files.map((f) => deleteObject(f.storageKey)));
  const productIds = [...new Set(files.flatMap((f) => f.productMedia.map((m) => m.productId)))];
  invalidate(tags.products(storeId), ...productIds.map(tags.product));
  return files.length;
}
