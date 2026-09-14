/**
 * A same-site path to continue to after logging in (?next=). Anything that could leave the site —
 * "//host", "/\\host", an absolute URL — is dropped.
 */
export function safeNextPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return undefined;
  return value;
}
