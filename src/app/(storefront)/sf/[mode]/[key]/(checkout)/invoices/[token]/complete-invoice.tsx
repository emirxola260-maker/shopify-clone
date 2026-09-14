"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useStorefront } from "@/storefront/context";
import { completeInvoiceAction } from "./actions";

/** "Complete order" on an invoice: places the order (payment pending) and opens its status page. */
export function CompleteInvoiceButton({ token, total }: { token: string; total: string }) {
  const { storeId, href } = useStorefront();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);

  const complete = () =>
    start(async () => {
      setError(null);
      let res: Awaited<ReturnType<typeof completeInvoiceAction>>;
      try {
        res = await completeInvoiceAction(storeId, token);
      } catch {
        return void setError("We couldn't complete your order. Check your connection and try again.");
      }
      if (!res.ok) return void setError(res.error);
      setDone(true);
      router.push(href(`/orders/${res.data.statusPageToken}`));
    });

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="rounded-[var(--sf-radius)] border border-[var(--sf-sale)] px-4 py-3 text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}
      <button type="button" className="sf-button w-full disabled:opacity-60" disabled={pending || done} onClick={complete}>
        {pending || done ? "Completing order…" : `Complete order · ${total}`}
      </button>
    </div>
  );
}
