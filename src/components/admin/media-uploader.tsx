"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export type MediaItem = { id: string; url: string; alt: string | null; mimeType?: string | null };

/**
 * Upload a file through /api/upload (stores it and creates a MediaFile row).
 *
 * The store handle goes in the query string, not the form: the route authorizes the request before
 * it reads the body, so it must be able to name the store without parsing anything. This is the one
 * caller — every upload in the admin comes through here.
 */
export async function uploadFile(storeHandle: string, file: File): Promise<MediaItem> {
  const body = new FormData();
  body.set("file", file);
  const res = await fetch(`/api/upload?store=${encodeURIComponent(storeHandle)}`, { method: "POST", body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
  return { id: data.media.id, url: data.media.url, alt: data.media.alt, mimeType: data.media.mimeType };
}

/**
 * Product media grid (Shopify layout: first item large). Drag files onto it or click to upload;
 * reorder with the arrow buttons; the first item is the featured image.
 */
export function MediaUploader({ storeHandle, value, onChange }: { storeHandle: string; value: MediaItem[]; onChange: (items: MediaItem[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (!list.length) return;
    setUploading((n) => n + list.length);
    const added: MediaItem[] = [];
    for (const file of list) {
      try {
        added.push(await uploadFile(storeHandle, file));
      } catch (e) {
        toast.error(`${file.name}: ${e instanceof Error ? e.message : "upload failed"}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (added.length) onChange([...value, ...added]);
  };

  const move = (index: number, delta: number) => {
    const next = [...value];
    const [item] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item);
    onChange(next);
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void upload(e.dataTransfer.files);
      }}
      className={cn("rounded-lg", dragOver && "ring-2 ring-[var(--p-link)]")}
    >
      <input ref={inputRef} type="file" accept="image/*,video/mp4,video/webm" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
      {value.length === 0 && uploading === 0 ? (
        <button type="button" onClick={() => inputRef.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--p-border-strong)] px-4 py-8 text-sm hover:bg-[var(--p-surface-hover)]">
          <span className="rounded-md border border-[var(--p-border-strong)] bg-white px-3 py-1 font-medium">Upload new</span>
          <span className="text-xs text-[var(--p-text-subdued)]">Accepts images and videos. Drop files here.</span>
        </button>
      ) : (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
          {value.map((m, i) => (
            <li key={m.id} className={cn("group relative overflow-hidden rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)]", i === 0 ? "col-span-2 row-span-2" : "aspect-square")}>
              {m.mimeType?.startsWith("video/") ? (
                <video src={m.url} className="h-full w-full object-cover" muted />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.url} alt={m.alt ?? ""} className={cn("h-full w-full object-cover", i === 0 && "aspect-square")} />
              )}
              <div className="absolute inset-x-1 top-1 flex justify-between opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                <span className="flex gap-1">
                  {i > 0 && (
                    <button type="button" aria-label="Move earlier" onClick={() => move(i, -1)} className="rounded bg-white/90 p-1 shadow">
                      <ArrowLeft className="size-3.5" />
                    </button>
                  )}
                  {i < value.length - 1 && (
                    <button type="button" aria-label="Move later" onClick={() => move(i, 1)} className="rounded bg-white/90 p-1 shadow">
                      <ArrowRight className="size-3.5" />
                    </button>
                  )}
                </span>
                <button type="button" aria-label="Remove media" onClick={() => onChange(value.filter((x) => x.id !== m.id))} className="rounded bg-white/90 p-1 shadow">
                  <X className="size-3.5" />
                </button>
              </div>
            </li>
          ))}
          {Array.from({ length: uploading }).map((_, i) => (
            <li key={`up-${i}`} className="grid aspect-square place-items-center rounded-lg border border-dashed border-[var(--p-border-strong)]">
              <Loader2 className="size-5 animate-spin text-[var(--p-text-subdued)]" />
            </li>
          ))}
          <li className="aspect-square">
            <button type="button" aria-label="Add media" onClick={() => inputRef.current?.click()} className="grid h-full w-full place-items-center rounded-lg border border-dashed border-[var(--p-border-strong)] hover:bg-[var(--p-surface-hover)]">
              <ImagePlus className="size-5 text-[var(--p-text-subdued)]" />
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
