"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/**
 * Contextual save bar: covers the top bar while a form has unsaved changes, and
 * warns before leaving the page (Polaris pattern).
 */
export function SaveBar({ dirty, saving, onSave, onDiscard, message = "Unsaved changes" }: { dirty: boolean; saving: boolean; onSave: () => void; onDiscard: () => void; message?: string }) {
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  if (!dirty && !saving) return null;
  return (
    <div role="region" aria-label="Unsaved changes" className="fixed inset-x-0 top-0 z-50 flex h-14 items-center gap-3 bg-[var(--p-topbar-bg)] px-4 text-white shadow-lg">
      <span className="mx-auto flex w-full max-w-6xl items-center gap-3">
        <span className="text-sm font-medium">{message}</span>
        <span className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" className="text-white hover:bg-white/10 hover:text-white" onClick={onDiscard} disabled={saving}>
            Discard
          </Button>
          <Button type="button" size="sm" className="bg-white text-black hover:bg-white/90" onClick={onSave} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </span>
      </span>
    </div>
  );
}
