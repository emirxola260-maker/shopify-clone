"use client";

import { useState, useTransition } from "react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Asks for a reset link. The answer is the same whether or not an account exists, so the form
 * can't be used to find out who has one.
 */
export function ForgotPasswordForm() {
  const [pending, start] = useTransition();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (sentTo) {
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>
          If an account exists for <strong>{sentTo}</strong>, we sent it a link to reset the password. The link works for one hour.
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
        const email = String(new FormData(e.currentTarget).get("email")).trim();
        start(async () => {
          setError(null);
          const { error } = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
          // unknown emails answer like known ones; only a real failure (rate limit, bad input) is shown
          if (error && error.status !== 404) return setError(error.status === 429 ? "Too many requests. Wait a minute and try again." : (error.message ?? "Could not send the link"));
          setSentTo(email);
        });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </div>
      {error && <p className="text-sm text-[var(--p-critical)]">{error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Sending…" : "Send reset link"}
      </Button>
    </form>
  );
}
