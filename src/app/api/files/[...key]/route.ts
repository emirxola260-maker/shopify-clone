import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { localPathFor } from "@/server/storage";

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".avif": "image/avif", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm", ".pdf": "application/pdf",
};

/** Serves files written by the "local" storage driver. */
export async function GET(_req: Request, ctx: RouteContext<"/api/files/[...key]">) {
  const { key } = await ctx.params;
  let full: string;
  try {
    full = localPathFor(key.join("/"));
    await stat(full);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const body = await readFile(full);
  return new Response(body, {
    headers: {
      "content-type": TYPES[path.extname(full).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(full.endsWith(".svg") ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } : {}),
    },
  });
}
