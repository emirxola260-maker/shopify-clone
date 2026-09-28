"use client";

import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { safeNextPath } from "@/lib/safe-next";

/**
 * "Continue with Google", drawn to Google's own sign-in branding: a light neutral surface with a
 * thin grey outline, the four-colour G to the left of the words, the words exactly, and nothing
 * else. The admin is always light, so only Google's light variant is needed.
 *
 * Only a server page renders this, and only when Sign in with Google is configured
 * (`googleSignInEnabled` in src/lib/google-sign-in.ts); nothing here reads the environment.
 *
 * `next` is where to continue afterwards. It goes through `safeNextPath` like the password form's,
 * so the only thing ever sent is a path on this site (the endpoint refuses anything else too), and a
 * refusal comes back to /login with the same `next`, so the person lands where they were going once
 * they try again.
 */
export function GoogleSignInButton({ next, loginHint }: { next?: string; loginHint?: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pressing Back on Google's page can restore this one from the back/forward cache with the button
  // still disabled. A page that is showing again is a page whose redirect did not happen.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);

  const start = async () => {
    setPending(true);
    setError(null);
    const callbackURL = safeNextPath(next) ?? "/stores";
    const errorCallbackURL = callbackURL === "/stores" ? "/login" : `/login?next=${encodeURIComponent(callbackURL)}`;
    try {
      const { error } = await authClient.signIn.social({ provider: "google", callbackURL, errorCallbackURL, loginHint });
      if (error) {
        setError(error.message ?? "Couldn't start signing in with Google. Try again.");
        setPending(false);
      }
      // otherwise the client is already taking the browser to Google, and the button stays disabled
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
      setPending(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={start}
        disabled={pending}
        aria-busy={pending || undefined}
        className="flex h-10 w-full items-center justify-center gap-3 rounded-lg border border-[#747775] bg-white px-3 text-sm font-medium text-[#1f1f1f] transition-colors hover:bg-[#f2f2f2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--p-link)] disabled:cursor-not-allowed disabled:opacity-60"
      >
        <GoogleMark />
        <span>Continue with Google</span>
      </button>
      {error && (
        <p role="alert" className="text-sm text-[var(--p-critical)]">
          {error}
        </p>
      )}
    </div>
  );
}

/** The two ways into the same account, one above the other. */
export function OrDivider() {
  return (
    <div className="my-5 flex items-center gap-3 text-xs text-[var(--p-text-subdued)]">
      <span aria-hidden className="h-px flex-1 bg-[var(--p-border)]" />
      or
      <span aria-hidden className="h-px flex-1 bg-[var(--p-border)]" />
    </div>
  );
}

/** Google's "G" in its four colours; decorative, because the words beside it say what it does. */
function GoogleMark() {
  return (
    <svg aria-hidden focusable="false" viewBox="0 0 48 48" className="size-[18px] shrink-0">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
