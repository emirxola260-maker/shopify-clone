"use client";

import { usePathname, useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Copy, FileIcon, Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { uploadFile } from "@/components/admin/media-uploader";
import { cn } from "@/lib/utils";
import { deleteFilesAction, updateFileAltAction } from "./actions";

type Row = { id: string; filename: string; url: string; alt: string | null; mimeType: string | null; byteSize: number | null; createdAt: string; references: number };

const size = (n: number | null) => (n == null ? "" : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function FilesTable({ handle, rows, total, page, pageSize, q }: { handle: string; rows: Row[]; total: number; page: number; pageSize: number; q: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const input = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(q);
  const [uploading, setUploading] = useState(0);
  const [pending, start] = useTransition();

  const upload = async (files: FileList) => {
    const list = Array.from(files);
    setUploading(list.length);
    let ok = 0;
    for (const f of list) {
      try {
        await uploadFile(handle, f);
        ok++;
      } catch (e) {
        toast.error(`${f.name}: ${e instanceof Error ? e.message : "upload failed"}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (ok) toast.success(`${ok} file${ok === 1 ? "" : "s"} uploaded`);
    router.refresh();
  };

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div
      className={cn("p-card overflow-hidden", pending && "opacity-80")}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
      }}
    >
      <input ref={input} type="file" multiple hidden accept="image/*,video/mp4,video/webm,application/pdf" onChange={(e) => e.target.files && upload(e.target.files)} />
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--p-border)] p-2">
        <form
          className="relative min-w-60 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            start(() => router.push(`${pathname}${search ? `?q=${encodeURIComponent(search)}` : ""}`));
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search files" aria-label="Search files" className="h-8 pl-8" />
        </form>
        {selected.size > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="text-[var(--p-critical)]"
            onClick={() => {
              if (!window.confirm(`Delete ${selected.size} file(s)? They will be removed from any products using them.`)) return;
              start(async () => {
                const res = await deleteFilesAction(handle, [...selected]);
                if (!res.ok) return void toast.error(res.error);
                toast.success(`${res.data} deleted`);
                setSelected(new Set());
                router.refresh();
              });
            }}
          >
            Delete {selected.size}
          </Button>
        )}
        <Button size="sm" onClick={() => input.current?.click()} disabled={uploading > 0}>
          <Upload className="size-4" /> {uploading > 0 ? `Uploading ${uploading}…` : "Upload files"}
        </Button>
      </div>
      <table className="w-full text-[13px]">
        <thead className="bg-[var(--p-surface-secondary)] text-left text-xs text-[var(--p-text-subdued)]">
          <tr>
            <th className="w-10 px-3 py-2">
              <Checkbox aria-label="Select all files" checked={rows.length > 0 && rows.every((r) => selected.has(r.id))} onCheckedChange={(c) => setSelected(c === true ? new Set(rows.map((r) => r.id)) : new Set())} />
            </th>
            <th className="px-2 py-2 font-medium">File name</th>
            <th className="px-2 py-2 font-medium">Alt text</th>
            <th className="px-2 py-2 font-medium">Date added</th>
            <th className="px-2 py-2 font-medium">Size</th>
            <th className="px-2 py-2 font-medium">References</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-[var(--p-border)]">
              <td className="px-3 py-2">
                <Checkbox aria-label={`Select ${r.filename}`} checked={selected.has(r.id)} onCheckedChange={(c) => setSelected((s) => { const n = new Set(s); if (c === true) n.add(r.id); else n.delete(r.id); return n; })} />
              </td>
              <td className="px-2 py-2">
                <span className="flex items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {r.mimeType?.startsWith("image/") ? <img src={r.url} alt="" className="h-full w-full object-cover" /> : <FileIcon className="size-4 text-[var(--p-text-subdued)]" />}
                  </span>
                  <span className="max-w-56 truncate">{r.filename}</span>
                </span>
              </td>
              <td className="px-2 py-2">
                <Input
                  aria-label={`Alt text for ${r.filename}`}
                  defaultValue={r.alt ?? ""}
                  placeholder="Add alt text"
                  className="h-8"
                  onBlur={(e) => {
                    if (e.target.value === (r.alt ?? "")) return;
                    start(async () => {
                      const res = await updateFileAltAction(handle, r.id, e.target.value);
                      if (res.ok) toast.success("Alt text saved");
                      else toast.error(res.error);
                    });
                  }}
                />
              </td>
              <td className="px-2 py-2 text-[var(--p-text-subdued)]">{new Date(r.createdAt).toLocaleDateString()}</td>
              <td className="px-2 py-2 text-[var(--p-text-subdued)]">{size(r.byteSize)}</td>
              <td className="px-2 py-2 text-[var(--p-text-subdued)]">{r.references ? `${r.references} product${r.references === 1 ? "" : "s"}` : "—"}</td>
              <td className="px-2 py-2">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Copy link to ${r.filename}`}
                  onClick={() => {
                    void navigator.clipboard.writeText(new URL(r.url, window.location.origin).toString());
                    toast.success("Link copied");
                  }}
                >
                  <Copy className="size-4" />
                </Button>
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="px-4 py-14 text-center text-[var(--p-text-subdued)]">
                {q ? `No files match “${q}”.` : "Upload images, videos and documents to use across your store. Drop files here."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {pages > 1 && (
        <div className="flex items-center justify-center gap-2 border-t border-[var(--p-border)] p-2 text-xs text-[var(--p-text-subdued)]">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => start(() => router.push(`${pathname}?page=${page - 1}`))}>Previous</Button>
          Page {page} of {pages}
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => start(() => router.push(`${pathname}?page=${page + 1}`))}>Next</Button>
        </div>
      )}
    </div>
  );
}
