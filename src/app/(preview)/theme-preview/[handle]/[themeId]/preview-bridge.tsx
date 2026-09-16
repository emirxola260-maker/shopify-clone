"use client";

import { useEffect } from "react";

/**
 * Talks to the theme editor around this frame: clicking a section selects it there, and the editor
 * asks us to scroll to one. Links are inert — the preview is a picture of one template, not a
 * storefront to browse.
 */
export function PreviewBridge() {
  useEffect(() => {
    const post = (message: Record<string, unknown>) => window.parent?.postMessage({ source: "shopcraft-preview", ...message }, window.location.origin);

    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("a, button, input, select, textarea, label, [role=button]")) e.preventDefault();
      const section = target?.closest<HTMLElement>("[data-section-id]");
      if (section) post({ type: "select", id: section.dataset.sectionId });
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.source !== "shopcraft-editor") return;
      if (e.data.type === "scrollTo") document.querySelector(`[data-section-id="${CSS.escape(String(e.data.id))}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (e.data.type === "highlight") {
        for (const el of document.querySelectorAll<HTMLElement>("[data-section-id]")) el.classList.toggle("sf-selected", el.dataset.sectionId === e.data.id);
      }
    };

    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", (e) => e.preventDefault(), true);
    window.addEventListener("message", onMessage);
    post({ type: "ready" });
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("message", onMessage);
    };
  }, []);
  return null;
}
