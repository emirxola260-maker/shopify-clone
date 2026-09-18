"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resendVerificationEmailAction } from "./actions";

/**
 * "Send me another one", for a link that expired or was already spent.
 *
 * Shaped like the forgot-password form, and for the same reason: the confirmation says what it
 * would say for any address, so the form answers "does this address have an account here?" with
 * nothing at all.
 */
export function ResendVerificationForm({ defaultEmail = "" }: { defaultEmail?: string }) {
  const [pending, start] = useTransition();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (sentTo) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>
          If <strong>{sentTo}</strong> is waiting to be verified, a new link is on its way. It works for one hour.
        </p>
        <p className="text-[var(--p-text-subdued)]">Didn&apos;t get it? Check your spam folder, or try again in a minute.</p>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
        start(async () => {
          setError(null);
          const res = await resendVerificationEmailAction(email);
          if (!res.ok) return setError(res.error);
          setSentTo(res.data.email);
        });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" defaultValue={defaultEmail} required />
      </div>
      {error && <p className="text-sm text-[var(--p-critical)]">{error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Sending…" : "Send a new link"}
      </Button>
    </form>
  );
}
