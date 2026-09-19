import { NextResponse } from "next/server";
import { db } from "@/server/db";
import { AuthError, requireStore } from "@/server/session";
import { putObject, storageKeyFor } from "@/server/storage";

/** The ceiling on one upload, in one place, so the check and the message it prints cannot disagree. */
const MAX_MB = 25;
export const MAX_BYTES = MAX_MB * 1024 * 1024;
/**
 * What the multipart wrapping around the file is allowed to weigh, on top of the file itself.
 *
 * `Content-Length` measures the whole body: the boundary, a `Content-Disposition` carrying the
 * filename, a `Content-Type` and the CRLFs between them. That is a couple of hundred bytes for the
 * form this route's one client sends (src/components/admin/media-uploader.tsx), and it is why the
 * header check is deliberately coarse — comparing the envelope against the file's own limit refuses
 * a file that is exactly 25 MB with a message saying it is larger than 25 MB. `file.size` below is
 * the exact limit; this one only exists to hang up on a body nobody should have to read.
 */
export const ENVELOPE_SLACK = 4096;
const TOO_LARGE = `File is larger than ${MAX_MB} MB`;
const ALLOWED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml", "video/mp4", "video/webm", "application/pdf"]);

/**
 * POST /api/upload?store={handle}, multipart/form-data { file: File, alt?: string }
 * Streams the file into the media bucket and records a MediaFile row.
 *
 * The handle is in the query string rather than in the body, and that is the whole point: this route
 * has to know who is asking before it reads a byte. Membership and `products:write` are checked
 * first, then a `Content-Length` over the limit is refused — both from the request line and headers
 * alone — so nobody without a session can make the server parse a multipart body of their choosing.
 * The `file.size` check below stays as the backstop: a chunked request declares no length at all.
 */
export async function POST(request: Request) {
  const handle = new URL(request.url).searchParams.get("store") ?? "";
  let store;
  try {
    ({ store } = await requireStore(handle, { products: ["write"] }));
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ error: e.message }, { status: e.code === "UNAUTHENTICATED" ? 401 : 403 });
    throw e;
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES + ENVELOPE_SLACK) return NextResponse.json({ error: TOO_LARGE }, { status: 413 });

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Missing file" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  if (!ALLOWED.has(file.type)) return NextResponse.json({ error: `Unsupported file type ${file.type}` }, { status: 415 });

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
