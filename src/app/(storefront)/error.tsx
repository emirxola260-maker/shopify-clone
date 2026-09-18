"use client";

import { useEffect } from "react";

/**
 * The shopper's side of the same boundary. It sits above sf/[mode]/[key]/layout.tsx, which is where
 * the theme variables and the storefront context are established — so this file can use neither, and
 * is styled the way (storefront)/not-found.tsx is: plain, neutral, and correct on a store whose
 * theme never got as far as rendering.
 *
 * For the same reason there is no "back to the shop" link: the storefront answers on three shapes of
 * URL (subdomain, custom domain and /s/{handle}), and only the layout below this one knows which of
 * them the visitor is on. `retry()` — re-fetch and re-render — is the honest offer here.
 */
export default function StorefrontError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Storefront page failed to render", error);
  }, [error]);

  return (
    <main className="grid min-h-screen place-items-center p-8 text-center">
      <div className="max-w-md">
        <h1 className="text-2xl font-semibold">Sorry, something went wrong.</h1>
        <p className="mt-2 text-neutral-600">
          This page could not be loaded. Nothing was charged and your cart is untouched.
        </p>
        <button
          type="button"
          onClick={() => retry()}
          className="mt-8 inline-flex min-h-12 items-center justify-center rounded-md bg-neutral-900 px-7 font-medium text-white transition-opacity hover:opacity-90"
        >
          Try again
        </button>
        <p className="mt-6 text-xs text-neutral-500">
          Reference <code data-testid="error-digest" className="font-mono">{error.digest ?? "unavailable"}</code>
        </p>
      </div>
    </main>
  );
}
