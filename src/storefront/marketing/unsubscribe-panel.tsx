"use client";

import { useState, useTransition } from "react";
import { resubscribeAction, unsubscribeAction } from "./unsubscribe-actions";

/**
 * The unsubscribe page's panel.
 *
 * It does **not** unsubscribe on page load, and that is the whole reason this is a page with a
 * button rather than a link that acts. Mail scanners, corporate link rewriters and clients that
 * prefetch follow every URL in an email; a GET that flipped consent would quietly unsubscribe
 * people who never clicked. So the page asks, and the answer is a POST the reader made.
 *
 * Resubscribe is offered afterwards for the reader who clicked by mistake, and **only** afterwards:
 * the undo runs on a half-hour capability the unsubscribe reply hands back, not on the eternal token
 * in the email. Arriving at an old link for a customer who is already unsubscribed shows what their
 * state is and no button — that link can always take consent away and can never give it back.
 */
export function UnsubscribePanel({ token, email, storeName, campaignTitle, subscribed }: { token: string; email: string; storeName: string; campaignTitle: string | null; subscribed: boolean }) {
  const [state, setState] = useState<"SUBSCRIBED" | "UNSUBSCRIBED">(subscribed ? "SUBSCRIBED" : "UNSUBSCRIBED");
  const [done, setDone] = useState(false);
  /** the undo capability, held only for as long as this page is open and only once it was earned */
  const [undo, setUndo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const run = (fn: () => Promise<{ ok: true; data: { state: "SUBSCRIBED" | "UNSUBSCRIBED"; undoToken?: string } } | { ok: false; error: string }>) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return setError(res.error);
      setError(null);
      setState(res.data.state);
      setUndo(res.data.undoToken ?? null);
      setDone(true);
    });

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">{storeName}</h1>

      {state === "UNSUBSCRIBED" ? (
        <>
          <p className="text-sm" data-unsubscribe-state="UNSUBSCRIBED">
            <strong>{email}</strong> {done ? "has been unsubscribed." : "is not subscribed to marketing email from this store."} You will still get emails about orders you place.
          </p>
          {undo && (
            <div>
              <button type="button" className="sf-button-secondary" disabled={busy} onClick={() => run(() => resubscribeAction(undo))}>
                {busy ? "Working…" : "Resubscribe"}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-sm" data-unsubscribe-state="SUBSCRIBED">
            Unsubscribe <strong>{email}</strong> from marketing email{campaignTitle ? <> you received about “{campaignTitle}”</> : null}? Emails about orders you place will still reach you.
          </p>
          <div>
            <button type="button" className="sf-button" disabled={busy} onClick={() => run(() => unsubscribeAction(token))}>
              {busy ? "Working…" : "Unsubscribe"}
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-[color-mix(in_srgb,var(--sf-text)_70%,red)]">
          {error}
        </p>
      )}
    </div>
  );
}
