"use client";

/**
 * The last boundary: a failure in one of the root layouts themselves, which the per-group error.tsx
 * files cannot catch because error.js does not wrap the layout above it in the same segment.
 *
 * This file *replaces* the root layout when it renders, so it has to be a whole document — and the
 * document it replaces is the one that imported the stylesheet and the font. Every style here is
 * therefore inline: a boundary that fires because the shell failed must not itself depend on the
 * shell having loaded. Being a Client Component, it cannot export `metadata` either, so the title is
 * React's <title> element (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md).
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <head>
        <title>Something went wrong</title>
      </head>
      <body style={{ margin: 0, minHeight: "100vh", background: "#f1f1f1", color: "#303030", fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" }}>
        <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "1.5rem" }}>
          <div style={{ maxWidth: "28rem", width: "100%", background: "#ffffff", border: "1px solid #e3e3e3", borderRadius: "12px", padding: "1.5rem", boxShadow: "0 1px 0 rgba(26,26,26,0.07)" }}>
            <h1 style={{ margin: 0, fontSize: "1.25rem", fontWeight: 600 }}>Something went wrong</h1>
            <p style={{ marginTop: "0.5rem", fontSize: "0.875rem", color: "#616161" }}>
              The page could not be loaded at all. Trying again is safe — nothing was saved.
            </p>
            <p style={{ marginTop: "1rem", fontSize: "0.875rem", color: "#616161" }}>
              Reference{" "}
              <code data-testid="error-digest" style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.75rem", background: "#f7f7f7", padding: "0.1rem 0.35rem", borderRadius: "4px" }}>
                {error.digest ?? "unavailable"}
              </code>
            </p>
            <button
              type="button"
              onClick={() => retry()}
              style={{ marginTop: "1.25rem", background: "#303030", color: "#ffffff", border: 0, borderRadius: "8px", padding: "0.5rem 0.9rem", fontSize: "0.875rem", fontWeight: 500, cursor: "pointer" }}
            >
              Try again
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
