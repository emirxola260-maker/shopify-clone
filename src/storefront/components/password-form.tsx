"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { unlockStorefrontAction } from "@/storefront/password-actions";

/** Ask for the store's password, then reload into the store. */
export function PasswordForm({ storeId, base }: { storeId: string; base: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  return (
    <form
      noValidate
      className="mt-8 flex flex-col items-center gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await unlockStorefrontAction(storeId, { password });
          if (!res.ok) return setError(res.error);
          setError(null);
          router.replace(base || "/");
          router.refresh();
        });
      }}
    >
      <label className="w-full max-w-xs text-left text-sm">
        <span className="mb-1 block">Password</span>
        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 py-2 outline-none focus-visible:border-[var(--sf-accent)]"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "password-error" : undefined}
        />
      </label>
      {error && (
        <p id="password-error" role="alert" className="text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className="sf-button w-full max-w-xs disabled:opacity-60">
        {busy ? "Checking…" : "Enter"}
      </button>
    </form>
  );
}
