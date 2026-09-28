import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safe-next";

/**
 * `safeNextPath` decides where /login sends somebody once they are signed in, and which
 * callbackURL / errorCallbackURL / newUserCallbackURL the Google endpoint accepts
 * (src/server/auth.ts). A browser does not read a URL the way a string comparison does: the WHATWG
 * parser drops every tab and newline before it looks, so `/\t/evil.example` is `//evil.example` by
 * the time it navigates — another site. Better Auth's own origin check refuses those on its POST
 * endpoints in production, but it is off under test and /login's redirect never passes through it,
 * so this helper has to be at least as strict on its own.
 */
const SITE = "https://shopcraft.invalid";

describe("safeNextPath", () => {
  it("keeps a path on this site, with its query and fragment", () => {
    for (const path of ["/", "/stores", "/accept-invitation/abc123", "/login?next=%2Faccept-invitation%2Fabc", "/stores/s1/products?q=a%2Fb#top"]) {
      expect(safeNextPath(path), path).toBe(path);
    }
  });

  it("drops anything that is not a path", () => {
    for (const value of [undefined, null, 42, ["/stores"], "", "stores", "https://evil.example/", "javascript:alert(1)"]) {
      expect(safeNextPath(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("drops every spelling a browser or a router reads as another site", () => {
    const offSite = ["//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/\t\n/evil.example", "/x\\y", "/%2F/evil.example", "/%5cevil.example"];
    for (const value of offSite) expect(safeNextPath(value), JSON.stringify(value)).toBeUndefined();
  });

  it("drops a control character anywhere, even where a browser would stay on the site", () => {
    for (const value of ["/stores\u0000", "/stores?x=\u0007", "/stores\u007f", "/stores\u0085"]) {
      expect(safeNextPath(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("only ever hands back a value a URL parser resolves to this same site", () => {
    const candidates = ["/", "/a", "//a", "/\\a", "/\ta", "/\t/a", "/ /a", "/./a", "/../a", "/.%2e/a", "/%09/a", "/@a", "/a?//b", "/a#//b", "/%2f%2fa"];
    for (const value of candidates) {
      const kept = safeNextPath(value);
      if (kept !== undefined) expect(new URL(kept, SITE).origin, JSON.stringify(value)).toBe(SITE);
    }
  });
});
