import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * File storage. STORAGE_DRIVER:
 *  - "s3":    Supabase Storage (or any S3) via S3_ENDPOINT / keys; public URLs from S3_PUBLIC_URL
 *  - "local": files under .data/uploads, served by /api/files/[...key] (default in development)
 *
 * The driver is resolved per call, never cached: `scripts/rewrite-media-urls.ts` reads it to repair
 * the URLs frozen into rows by an earlier driver, and has to be able to say which one it resolved.
 */
export const storageDriver = (): "s3" | "local" => (process.env.STORAGE_DRIVER === "s3" || (process.env.NODE_ENV === "production" && process.env.STORAGE_DRIVER !== "local") ? "s3" : "local");

const driver = storageDriver;

/** Where the local driver serves files from; the prefix of every URL minted while it was on. */
export const LOCAL_PUBLIC_BASE = "/api/files";

export const LOCAL_UPLOAD_DIR = path.join(process.cwd(), ".data", "uploads");

let client: S3Client | null = null;
function s3() {
  if (!client) {
    client = new S3Client({
      forcePathStyle: true,
      region: process.env.S3_REGION ?? "local",
      endpoint: process.env.S3_ENDPOINT,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
      },
    });
  }
  return client;
}

const bucket = () => process.env.S3_BUCKET ?? "media";

/**
 * The prefix `publicUrl` puts in front of a storage key. Empty only when the s3 driver is on and
 * S3_PUBLIC_URL is unset — a misconfiguration the rewrite script refuses to act on.
 */
export function publicBase() {
  if (driver() === "local") return LOCAL_PUBLIC_BASE;
  return (process.env.S3_PUBLIC_URL ?? "").replace(/\/$/, "");
}

export function publicUrl(key: string) {
  return `${publicBase()}/${key}`;
}

export function storageKeyFor(storeId: string, filename: string) {
  const ext = path.extname(filename).toLowerCase().replace(/[^a-z0-9.]/g, "");
  const base = path
    .basename(filename, path.extname(filename))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "file";
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `stores/${storeId}/${stamp}-${rand}-${base}${ext}`;
}

/** Resolve a key inside the local upload dir, refusing path traversal. */
export function localPathFor(key: string) {
  const full = path.resolve(LOCAL_UPLOAD_DIR, key);
  if (!full.startsWith(LOCAL_UPLOAD_DIR + path.sep)) throw new Error("Invalid storage key");
  return full;
}

export async function putObject(key: string, body: Uint8Array, contentType: string) {
  if (driver() === "local") {
    const full = localPathFor(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, body);
    return { key, url: publicUrl(key) };
  }
  await s3().send(
    new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType, CacheControl: "public, max-age=31536000, immutable" }),
  );
  return { key, url: publicUrl(key) };
}

export async function deleteObject(key: string) {
  if (driver() === "local") {
    await rm(localPathFor(key), { force: true });
    return;
  }
  await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}
