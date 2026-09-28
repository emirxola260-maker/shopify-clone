/**
 * Sign in with Google, the parts that are pure: whether it is switched on, and what /login says when
 * Google sends somebody back with an error. The flow and its gates live in src/server/auth.ts.
 *
 * It is opt-in by configuration. With neither variable set there is no provider and no button, the
 * Google endpoints answer that there is no such provider, /login ignores `?error=`, and the platform
 * behaves as it did before Google existed. Half a
 * configuration counts as none: a client id without its secret builds a button that fails at
 * Google's token endpoint after the person has already chosen an account, so it is refused here and
 * the boot check (`checkEnv` in src/lib/env.ts) names the missing half instead.
 */

type Env = Record<string, string | undefined>;

export type GoogleCredentials = { clientId: string; clientSecret: string };

/** Both values, trimmed, or null. A blank value is an unset one. */
export function googleCredentials(env: Env): GoogleCredentials | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** What a page asks before it draws the button. The server decides; the client never reads env. */
export const googleSignInEnabled = (env: Env) => googleCredentials(env) !== null;

/**
 * The refusals src/server/auth.ts's `validateUserInfo` returns. Better Auth carries each one to the
 * sign-in's `errorCallbackURL` as `?error=<code>`, which is how /login knows which sentence to show.
 */
export const GOOGLE_REFUSALS = {
  /** No account for this address, sign-ups are invite only, and nobody invited it. */
  inviteOnly: "signup_invite_only",
  /** Google itself has not verified the address, so it proves nothing about who owns it. */
  providerEmailUnverified: "provider_email_unverified",
  /** The address belongs to a storefront shopper, who is not staff and was not invited as staff. */
  customerAccount: "customer_account",
} as const;

const MESSAGES: Record<string, string> = {
  [GOOGLE_REFUSALS.inviteOnly]:
    "There's no account for that Google address, and sign-ups here are by invitation only. If you were invited, continue with the Google account for the address the invitation was sent to, or ask the platform owner for an invitation.",
  [GOOGLE_REFUSALS.providerEmailUnverified]:
    "Google hasn't verified that email address, so it can't be used to sign in here. Verify it in your Google account, or log in with your email and password.",
  [GOOGLE_REFUSALS.customerAccount]:
    "That Google address belongs to a customer account on one of the stores here, and customer accounts can't open the admin. Continue with a different Google account, or ask a store owner to invite you as staff.",
  // Better Auth's own refusal to link Google onto an existing account: that account's address was
  // never verified, or Google has not verified it. The usual cause is the first, and then the row may
  // be somebody else's: a password sign-up needs no verified address, so anyone can register another
  // person's. Verifying it as it stands would let Google link onto a row whose password, and whose
  // sessions, are the squatter's. So the reset comes first — it replaces that password, and
  // `revokeSessionsOnPasswordReset` (src/server/auth.ts) ends every session the old one opened —
  // and only then the verification that lets Google link.
  account_not_linked:
    "An account with this email already exists, and Google can't be connected to it yet. Reset its password first with “Forgot your password?” below — that also signs out anyone who knew the old one. Then log in, verify your email address at /verify-email, and Continue with Google will connect to it.",
  email_not_verified: "Your account's email address hasn't been verified yet. Use the link in the verification email we sent you, then continue with Google again.",
  // what Google sends back when the person closes its account chooser or presses Cancel
  access_denied: "Google sign-in was cancelled. Try again, or log in with your email and password.",
};

/** The round trip went stale or was replayed: the state expired, its cookie was lost, the code was spent. */
const INTERRUPTED = new Set(["state_mismatch", "state_invalid", "state_not_found", "state_generation_error", "invalid_code", "no_code"]);
const INTERRUPTED_MESSAGE = "The Google sign-in expired or was interrupted before it finished. Start again with Continue with Google.";

const GENERAL_MESSAGE = "We couldn't sign you in with Google. Try again, or log in with your email and password.";

/**
 * The sentence /login shows for `?error=`, or null when there is none.
 *
 * The code only ever *selects* one of the sentences above; it is never shown, and neither is the
 * `error_description` Better Auth sends beside it. Both are in a URL anybody can write, and a login
 * page that repeats what its query string says is a phishing page with this platform's name on it.
 */
export function googleSignInErrorMessage(code: unknown): string | null {
  if (typeof code !== "string" || !code) return null;
  if (Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
  if (INTERRUPTED.has(code)) return INTERRUPTED_MESSAGE;
  return GENERAL_MESSAGE;
}

/**
 * What /login shows above its form for `?error=`: a sentence only while Google is switched on. With
 * it off there is no button and no round trip to report on, and every sentence above would point at
 * a "Continue with Google" the page does not have.
 */
export function googleLoginNotice(env: Env, code: unknown): string | null {
  return googleSignInEnabled(env) ? googleSignInErrorMessage(code) : null;
}
