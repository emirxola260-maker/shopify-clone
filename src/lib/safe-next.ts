/** Any C0 or C1 control character, DEL included. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;
/** An encoded "/" or "\" in the path, which a router that decodes before it resolves reads as a separator. */
const ENCODED_SEPARATOR = /%2f|%5c/i;
const ORIGIN = "https://next.invalid";

/**
 * A same-site path to continue to after logging in (?next=), and the only kind of place the Google
 * sign-in endpoint accepts to come back to (src/server/auth.ts). Anything that could leave the site
 * is dropped.
 *
 * A prefix check is not enough, because a browser does not read a URL the way a string comparison
 * does: the WHATWG parser removes every tab and newline before it looks, so "/\t/evil.example"
 * starts with a single slash here and is "//evil.example" — another site — by the time it navigates.
 * So the rule is Better Auth's own for a relative redirect (`isSafeRelativeURL`,
 * node_modules/better-auth/dist/auth/trusted-origins.mjs): no control character and no backslash
 * anywhere, no encoded separator in the path, and a parser must resolve it to this same origin. That
 * check guards Better Auth's POST endpoints in production only (it is skipped under test), and /login's
 * own redirect never passes through it, so this does not lean on it.
 */
export function safeNextPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || CONTROL_CHARACTER.test(value)) return undefined;
  const pathEnd = value.search(/[?#]/);
  if (ENCODED_SEPARATOR.test(pathEnd === -1 ? value : value.slice(0, pathEnd))) return undefined;
  try {
    return new URL(value, ORIGIN).origin === ORIGIN ? value : undefined;
  } catch {
    return undefined;
  }
}
