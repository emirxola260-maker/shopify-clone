"use client";

import { createAuthClient } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";

function create() {
  // The storefront's own origin: the session cookie is set on (and only sent to) this store's host.
  return createAuthClient({ baseURL: window.location.origin, plugins: [emailOTPClient()] });
}

let client: ReturnType<typeof create> | null = null;

/** Better Auth client for customer logins on this storefront (created on first use, in the browser). */
export function storefrontAuth() {
  client ??= create();
  return client;
}

type AuthFailure = { code?: string; message?: string; status?: number } | null | undefined;

/** Buyer-facing text for a failed code request or sign-in. */
export function loginErrorMessage(error: AuthFailure) {
  if (!error) return "Something went wrong. Try again.";
  if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  switch (error.code) {
    case "INVALID_OTP":
      return "Incorrect code. Check the code in your email and try again.";
    case "OTP_EXPIRED":
      return "This code has expired. Request a new code.";
    case "TOO_MANY_ATTEMPTS":
      return "Too many incorrect attempts. Request a new code.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    default:
      return "Something went wrong. Try again.";
  }
}
