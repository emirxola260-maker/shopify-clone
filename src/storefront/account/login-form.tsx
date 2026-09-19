"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { completeCustomerLogin } from "./actions";
import { loginErrorMessage, storefrontAuth } from "./auth-client";
import { cardClass, errorTextClass, inputClass, labelTextClass, linkButtonClass } from "./styles";

/** Seconds before another code can be requested for the same email. */
export const RESEND_COOLDOWN_SECONDS = 30;

const CONNECTION_ERROR = "We couldn't reach the store. Check your connection and try again.";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Busy = null | "send" | "resend" | "verify" | "navigating";

/**
 * Two-step login: the buyer's email, then the 6-digit code emailed to it. The code sign-in runs
 * against this storefront's own /api/auth, then a Server Action links the store's customer.
 *
 * `requiredForCheckout` is the one case where the buyer did not choose to be here: the store
 * requires an account and the checkout page bounced them. The page then says why.
 */
export function LoginForm({ storeName, next, requiredForCheckout = false }: { storeName: string; next: string; requiredForCheckout?: boolean }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  const remaining = Math.max(0, Math.ceil((sentAt + RESEND_COOLDOWN_SECONDS * 1000 - now) / 1000));

  // count down to the next allowed resend
  useEffect(() => {
    if (step !== "code" || !sentAt) return;
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= sentAt + RESEND_COOLDOWN_SECONDS * 1000) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [step, sentAt]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  const run = async (kind: Exclude<Busy, null | "navigating">, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch {
      setError(CONNECTION_ERROR);
    } finally {
      setBusy((b) => (b === "navigating" ? b : null));
    }
  };

  const sendCode = (resend: boolean) =>
    run(resend ? "resend" : "send", async () => {
      const address = (resend ? sentTo : email).trim().toLowerCase();
      if (!EMAIL_PATTERN.test(address)) {
        setError("Enter a valid email address.");
        return;
      }
      const { error: failure } = await storefrontAuth().emailOtp.sendVerificationOtp({ email: address, type: "sign-in" });
      if (failure) {
        setError(loginErrorMessage(failure));
        return;
      }
      const t = Date.now();
      setSentTo(address);
      setSentAt(t);
      setNow(t);
      setCode("");
      setStep("code");
      if (resend) setNotice(`We sent a new code to ${address}.`);
    });

  const verify = () =>
    run("verify", async () => {
      const otp = code.trim();
      if (!/^\d{6}$/.test(otp)) {
        setError("Enter the 6-digit code from your email.");
        codeRef.current?.focus();
        return;
      }
      const { error: failure } = await storefrontAuth().signIn.emailOtp({ email: sentTo, otp });
      if (failure) {
        setError(loginErrorMessage(failure));
        setCode("");
        codeRef.current?.focus();
        return;
      }
      const res = await completeCustomerLogin();
      if (!res.ok) {
        setError(res.error);
        setCode("");
        return;
      }
      // a full page load, so nothing kept from before the login (hidden pages, drafts) carries over
      setBusy("navigating");
      window.location.assign(next);
    });

  const changeEmail = () => {
    setStep("email");
    setCode("");
    setError(null);
    setNotice(null);
  };

  const errorLine = error && (
    <p id={errorId} role="alert" className={cn(errorTextClass, "text-sm")}>
      {error}
    </p>
  );

  return (
    <div className="mx-auto w-full max-w-md px-5 py-14 sm:py-20">
      <div className={cn(cardClass, "p-6 sm:p-8")}>
        <p className="text-sm opacity-60">{storeName}</p>
        <h1 className="sf-heading mt-1 text-[calc(1.75rem*var(--sf-heading-scale))]">Log in</h1>
        {requiredForCheckout && (
          <p className="mt-3 rounded-[var(--sf-radius)] bg-[var(--sf-muted)] px-4 py-3 text-sm">{storeName} asks you to log in before checking out. Your cart is waiting — we&apos;ll take you back to it.</p>
        )}

        {step === "email" ? (
          <form
            noValidate
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode(false);
            }}
          >
            <p className="text-sm opacity-75">Enter your email and we&apos;ll send you a login code.</p>
            <label className="block">
              <span className={labelTextClass}>Email</span>
              <input
                type="email"
                name="email"
                autoComplete="email"
                inputMode="email"
                required
                className={inputClass}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? errorId : undefined}
              />
            </label>
            {errorLine}
            <button type="submit" className="sf-button w-full disabled:opacity-60" disabled={busy !== null}>
              {busy === "send" ? "Sending code…" : "Continue"}
            </button>
          </form>
        ) : (
          <form
            noValidate
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <p className="text-sm opacity-75">
              We sent a code to <span className="font-medium opacity-100">{sentTo}</span>. Enter it below to log in.
            </p>
            <label className="block">
              <span className={labelTextClass}>6-digit code</span>
              <input
                ref={codeRef}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                className={cn(inputClass, "text-center text-xl tabular-nums tracking-[0.4em]")}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? errorId : undefined}
              />
            </label>
            {notice && (
              <p role="status" className="text-sm">
                {notice}
              </p>
            )}
            {errorLine}
            <button type="submit" className="sf-button w-full disabled:opacity-60" disabled={busy !== null}>
              {busy === "verify" || busy === "navigating" ? "Logging in…" : "Log in"}
            </button>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button type="button" className={linkButtonClass} onClick={changeEmail} disabled={busy !== null}>
                Use a different email
              </button>
              <button type="button" className={linkButtonClass} onClick={() => void sendCode(true)} disabled={busy !== null || remaining > 0}>
                {busy === "resend" ? "Sending…" : remaining > 0 ? `Resend code in ${remaining}s` : "Resend code"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
