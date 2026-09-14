"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { finalizeCardPaymentAction } from "@/storefront/checkout-actions";

const RETRY_EVERY_MS = 3_000;
const GIVE_UP_AFTER_MS = 120_000;

type Status = { kind: "checking" } | { kind: "placed" } | { kind: "failed"; message: string } | { kind: "slow" };

/**
 * Confirms a redirect-based card payment from the browser: a server action (not the page render)
 * places the order, so a declined payment is a message instead of an error page and the order's
 * cache invalidation runs. A payment still processing is checked again every few seconds.
 */
export function PaymentStatus({ storeId, base, paymentIntentId, hasCheckout }: { storeId: string; base: string; paymentIntentId: string | null; hasCheckout: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>({ kind: "checking" });

  useEffect(() => {
    if (!paymentIntentId || !hasCheckout) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const check = async () => {
      // a network failure is treated like "still processing": the next attempt tries again
      const res = await finalizeCardPaymentAction(storeId, paymentIntentId).catch(() => null);
      if (stopped) return;
      if (res && !res.ok) return setStatus({ kind: "failed", message: res.error });
      const token = res?.ok ? res.data?.orderToken : null;
      if (token) {
        setStatus({ kind: "placed" });
        router.replace(`${base}/orders/${token}`);
        return;
      }
      if (Date.now() - startedAt >= GIVE_UP_AFTER_MS) return setStatus({ kind: "slow" });
      timer = setTimeout(check, RETRY_EVERY_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [storeId, base, paymentIntentId, hasCheckout, router]);

  const checkout = `${base}/checkout`;

  if (!paymentIntentId) {
    return (
      <Panel title="We couldn't find your payment" body="Return to checkout to review your order and pay.">
        <Link href={checkout} className="sf-button mt-8">Return to checkout</Link>
      </Panel>
    );
  }

  // nothing here to confirm it against, and it may well have gone through: never say it failed
  if (!hasCheckout) {
    return (
      <Panel
        title="We can't show this payment here"
        body="This browser doesn't have the checkout the payment was made from. If your payment went through, you'll receive an order confirmation email shortly, so there's no need to pay again."
      >
        <Link href={`${base}/`} className="sf-button mt-8">Continue shopping</Link>
      </Panel>
    );
  }

  switch (status.kind) {
    case "failed":
      return (
        <Panel title="Your payment didn't go through" body={status.message} alert>
          <Link href={checkout} className="sf-button mt-8">Return to checkout</Link>
        </Panel>
      );
    case "slow":
      return (
        <Panel title="We're still confirming your payment" body="This is taking longer than usual. We'll email you as soon as your order is confirmed, so there's no need to pay again.">
          <Link href={`${base}/`} className="sf-button mt-8">Continue shopping</Link>
        </Panel>
      );
    case "placed":
      return <Panel title="Payment confirmed" body="Taking you to your order…" />;
    default:
      return <Panel title="We're confirming your payment" body="This can take a moment. Please keep this page open." busy />;
  }
}

function Panel({ title, body, alert, busy, children }: { title: string; body: string; alert?: boolean; busy?: boolean; children?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-xl px-5 py-24 text-center" role={alert ? "alert" : "status"} aria-busy={busy || undefined}>
      {busy && <span aria-hidden className="mx-auto mb-6 block size-8 animate-spin rounded-full border-2 border-[color-mix(in_srgb,var(--sf-text)_20%,transparent)] border-t-[var(--sf-text)]" />}
      <h1 className="sf-heading text-3xl">{title}</h1>
      <p className="mt-3 opacity-70">{body}</p>
      {children}
    </div>
  );
}
