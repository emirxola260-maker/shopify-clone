import { NextResponse } from "next/server";
import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { putObject, storageKeyFor } from "@/server/storage";

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml", "video/mp4", "video/webm", "application/pdf"]);

/**
 * POST multipart/form-data { store: handle, file: File, alt?: string }
 * Streams the file into the media bucket and records a MediaFile row.
 */
export async function POST(request: Request) {
  const form = await request.formData();
  const handle = String(form.get("store") ?? "");
  const file = form.get("file");
  if (!handle || !(file instanceof File)) return NextResponse.json({ error: "Missing store or file" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "File is larger than 25 MB" }, { status: 413 });
  if (!ALLOWED.has(file.type)) return NextResponse.json({ error: `Unsupported file type ${file.type}` }, { status: 415 });

  let store;
  try {
    ({ store } = await requireStore(handle, { products: ["write"] }));
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: e.message }, { status: e.code === "UNAUTHENTICATED" ? 401 : 403 });
    throw e;
  }

  const key = storageKeyFor(store.id, file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { url } = await putObject(key, bytes, file.type);

  const media = await db.mediaFile.create({
    data: {
      storeId: store.id,
      mediaContentType: file.type.startsWith("video/") ? "VIDEO" : "IMAGE",
      status: "READY",
      filename: file.name,
      storageKey: key,
      url,
      mimeType: file.type,
      byteSize: file.size,
      alt: form.get("alt") ? String(form.get("alt")) : null,
    },
  });
  return NextResponse.json({ media });
}
