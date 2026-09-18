"use client";

import { useEffect } from "react";

/**
 * The third root layout's boundary: the theme editor's preview frame.
 *
 * It is not merchant-facing in the usual sense — nobody navigates here, the editor loads it in an
 * iframe (theme-editor.tsx) — which is exactly why it needs its own file. Without one, a theme with
 * a malformed section, or a missing store handle or theme id, drops the framework's stock error
 * screen inside the panel the merchant is editing in, with no digest to quote and no way back.
 * global-error.tsx does not cover it: that only fires for a failure in the root layout itself.
 *
 * Deliberately plainer than the other two: no illustration, no "go home" link (there is no home
 * inside an iframe), one line saying which part failed and the digest that names it in the log.
 */
export default function PreviewError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Theme preview failed to render", error);
  }, [error]);

  return (
    <main className="grid min-h-screen place-items-center p-6 text-center">
      <div className="max-w-sm">
        <h1 className="text-lg font-semibold">This preview could not be rendered</h1>
        <p className="mt-2 text-sm text-neutral-600">
          The theme, or the page it is previewing, failed to load. Your saved theme is unchanged.
        </p>
        <button
          type="button"
          onClick={() => retry()}
          className="mt-6 inline-flex min-h-10 items-center justify-center rounded-md bg-neutral-900 px-5 text-sm font-medium text-white transition-opacity hover:opacity-90"
        >
          Try again
        </button>
        <p className="mt-5 text-xs text-neutral-500">
          Reference <code data-testid="error-digest" className="font-mono">{error.digest ?? "unavailable"}</code>
        </p>
      </div>
    </main>
  );
}
