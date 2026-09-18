"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AdminPage, Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";

/**
 * Every uncaught render or data error below (platform) stops here instead of at the framework's
 * built-in screen. It does not cover the root layout itself — that is src/app/global-error.tsx.
 *
 * Two things worth stating, because both are easy to get wrong from memory:
 *
 * - The recovery prop in this Next is `retry`, not `reset`. `retry()` re-fetches and re-renders the
 *   boundary's children, which is what a merchant means by "try again"; `reset()` only clears the
 *   boundary's own state and would show the same failure straight back.
 * - `error.message` is deliberately generic for anything thrown on the server, so the digest is the
 *   only handle onto the server log. It is printed on the page rather than hidden in the console,
 *   because the person who can quote it is the person looking at the screen.
 */
export default function PlatformError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Admin page failed to render", error);
  }, [error]);

  return (
    <AdminPage title="Something went wrong" narrow>
      <Card>
        <p className="text-sm text-[var(--p-text-subdued)]">
          This page could not be loaded. Nothing you were doing was saved, so trying again is safe.
        </p>
        <p className="mt-4 text-sm">
          <span className="text-[var(--p-text-subdued)]">Reference</span>{" "}
          <code data-testid="error-digest" className="rounded bg-[var(--p-surface-secondary)] px-1.5 py-0.5 font-mono text-xs">
            {error.digest ?? "unavailable"}
          </code>
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={() => retry()}>Try again</Button>
          <Button variant="outline" asChild>
            <Link href="/stores">Back to your stores</Link>
          </Button>
        </div>
      </Card>
    </AdminPage>
  );
}
