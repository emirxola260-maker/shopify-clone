import type { Metadata } from "next";
import Link from "next/link";
import { Inter } from "next/font/google";
import { ShoppingBag } from "lucide-react";
import { PLATFORM_NAME } from "@/lib/brand";
import "@/app/globals.css";

/**
 * The 404 for a URL that matches no route at all.
 *
 * There is no src/app/layout.tsx in this app — (platform), (storefront) and (preview) each own a
 * root layout — so there is no single layout a plain app/not-found.tsx could render inside. This
 * file is the documented answer to that: Next skips rendering entirely and returns this page, which
 * therefore has to be a whole document and has to bring its own stylesheet and font.
 *
 * It does not replace the two storefront not-found.tsx files. Those are the `notFound()` targets on
 * a matched storefront route, and they are what makes a missing product read as a store page rather
 * than as a platform error. This one only ever answers on a URL the router could not place at all —
 * in practice the platform host, since every storefront host is rewritten into /sf/… by the proxy
 * and lands on the catch-all there.
 */

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: `Page not found · ${PLATFORM_NAME}`,
  description: "That address does not exist.",
};

export default function GlobalNotFound() {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-[var(--p-bg)] text-[var(--p-text)] antialiased">
        <main className="flex min-h-screen items-center justify-center p-6">
          <div className="w-full max-w-sm">
            <div className="mb-6 flex items-center gap-2">
              <span className="grid size-9 place-items-center rounded-lg bg-[var(--p-text)] text-white">
                <ShoppingBag className="size-5" />
              </span>
              <span className="text-lg font-semibold tracking-tight">{PLATFORM_NAME}</span>
            </div>
            <div className="rounded-xl border border-[var(--p-border)] bg-[var(--p-surface)] p-6 shadow-[var(--p-shadow-card)]">
              <p className="text-sm font-medium tracking-[0.2em] text-[var(--p-text-subdued)]">404</p>
              <h1 className="mt-2 text-xl font-semibold">Page not found</h1>
              <p className="mt-1 text-sm text-[var(--p-text-subdued)]">
                That address does not exist. It may have been moved, or the link that brought you here may be out of date.
              </p>
              <p className="mt-6 text-sm">
                <Link href="/stores" className="text-[var(--p-link)] hover:underline">
                  Go to your stores
                </Link>
              </p>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
