import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextConfig } from "next";

/**
 * next.config.ts is evaluated once per import and reads process.env at that moment, so every case
 * here stubs the environment first and then re-imports the module. What is pinned: the response
 * headers every route carries, and the fact that the image optimizer is scoped to the one bucket
 * this app actually serves images from rather than to every Supabase project on the internet.
 */

type HeaderRule = { source: string; headers: { key: string; value: string }[] };
type RemotePattern = { protocol?: string; hostname: string; port?: string; pathname?: string };

const SUPABASE = "https://abcdefghijklm.supabase.co/storage/v1/object/public/media";

async function loadConfig(env: Record<string, string | undefined> = {}): Promise<NextConfig> {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return (await import("../../next.config")).default;
}

/** The header rule that matches every path, as a case-insensitive key → value map. */
async function headersFor(config: NextConfig, source = "/(.*)"): Promise<Map<string, string>> {
  const rules = (await config.headers!()) as HeaderRule[];
  const rule = rules.find((r) => r.source === source);
  expect(rule, `expected one header rule for ${source}`).toBeTruthy();
  return new Map(rule!.headers.map((h) => [h.key.toLowerCase(), h.value]));
}

const patterns = (config: NextConfig) => (config.images?.remotePatterns ?? []) as RemotePattern[];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("next.config headers", () => {
  it("doesn't announce the framework", async () => {
    expect((await loadConfig()).poweredByHeader).toBe(false);
  });

  it("sends the baseline security headers on every path", async () => {
    const headers = await headersFor(await loadConfig());
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("permissions-policy")).toMatch(/camera=\(\)/);
    expect(headers.get("permissions-policy")).toMatch(/microphone=\(\)/);
    expect(headers.get("permissions-policy")).toMatch(/geolocation=\(\)/);
    // the theme editor's preview iframe is same-origin, so 'self' is the whole policy we can enforce
    expect(headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
  });

  it("promises HTTPS only where there is HTTPS", async () => {
    expect((await headersFor(await loadConfig({ NODE_ENV: "development" }))).has("strict-transport-security")).toBe(false);
    const prod = await headersFor(await loadConfig({ NODE_ENV: "production" }));
    expect(prod.get("strict-transport-security")).toBe("max-age=63072000; includeSubDomains");
  });

  it("reports the full policy instead of enforcing it, and names no origin this app doesn't use", async () => {
    const headers = await headersFor(await loadConfig({ S3_PUBLIC_URL: SUPABASE }));
    const report = headers.get("content-security-policy-report-only");
    expect(report, "expected a report-only CSP").toBeTruthy();
    // a nonce can't be prerendered under cacheComponents, so the real script-src stays report-only
    expect(headers.get("content-security-policy")).not.toContain("script-src");
    expect(report).toContain("default-src 'self'");
    expect(report).toContain("frame-ancestors 'self'");
    const allowed = new Set([new URL(SUPABASE).origin, "https://js.stripe.com", "https://api.stripe.com", "https://hooks.stripe.com"]);
    for (const origin of report!.match(/https?:\/\/[^\s;]+/g) ?? []) expect(allowed, `${origin} is in the policy but nothing loads it`).toContain(origin);
  });

  /**
   * A config header wins over one a route handler set on the same response, which would have
   * silently thrown away the `default-src 'none'` that stops an uploaded SVG from running scripts
   * when it is opened at its own URL (src/app/api/files/[...key]/route.ts). A `source` cannot be
   * conditioned on the extension, so the rule below does not restate that policy — it *widens* it
   * from SVGs to every file the route serves. Keep the last-wins order under test.
   */
  it("doesn't loosen the served-file policy that protects uploaded SVGs", async () => {
    const config = await loadConfig();
    const sources = ((await config.headers!()) as HeaderRule[]).map((r) => r.source);
    expect(sources.indexOf("/api/files/(.*)")).toBeGreaterThan(sources.indexOf("/(.*)"));
    const files = await headersFor(config, "/api/files/(.*)");
    expect(files.get("content-security-policy")).toContain("default-src 'none'");
    expect(files.get("content-security-policy")).toContain("frame-ancestors 'self'");
  });
});

describe("next.config image optimizer", () => {
  it("optimizes one bucket path, not every Supabase project", async () => {
    const remote = patterns(await loadConfig({ S3_PUBLIC_URL: SUPABASE }));
    expect(remote.some((p) => p.hostname.startsWith("**."))).toBe(false);
    for (const p of remote.filter((p) => p.protocol === "https")) {
      expect(p.pathname, `${p.hostname} has no pathname prefix`).toBeTruthy();
      expect(p.pathname).toMatch(/\/\*\*$/);
    }
    expect(remote).toContainEqual(expect.objectContaining({ protocol: "https", hostname: "abcdefghijklm.supabase.co", pathname: "/storage/v1/object/public/media/**" }));
  });

  /**
   * next.config.ts is evaluated before anything else, so a bad value here is the first thing that
   * runs and the last thing anyone can debug: an unwrapped `new URL()` died with a bare
   * `TypeError: Invalid URL` naming neither the variable nor the file, and ahead of the checkEnv()
   * report in src/lib/env.ts. A scheme-less value is exactly the typo this variable's shape invites.
   */
  it("names the variable when S3_PUBLIC_URL cannot be parsed", async () => {
    await expect(loadConfig({ S3_PUBLIC_URL: "abcdefghijklm.supabase.co/storage/v1/object/public/media" })).rejects.toThrow(/S3_PUBLIC_URL/);
    // and it is not swallowed into an empty pattern list, which would 400 every remote image
    await expect(loadConfig({ S3_PUBLIC_URL: "not a url at all" })).rejects.toThrow(/not a valid absolute URL/);
  });

  it("keeps the local Supabase stack usable, with or without a configured bucket", async () => {
    const local = patterns(await loadConfig({ S3_PUBLIC_URL: "http://127.0.0.1:54321/storage/v1/object/public/media" }));
    expect(local).toContainEqual(expect.objectContaining({ protocol: "http", hostname: "127.0.0.1", port: "54321" }));
    const none = patterns(await loadConfig({ S3_PUBLIC_URL: undefined }));
    expect(none.every((p) => p.protocol === "http")).toBe(true);
    expect(none.map((p) => p.hostname).sort()).toEqual(["127.0.0.1", "localhost"]);
  });
});

describe("next.config file conventions", () => {
  /**
   * src/app/global-not-found.tsx is inert without this flag: the file is simply ignored and every
   * unmatched URL falls back to the framework's stock "404: This page could not be found.". The
   * flag is what makes the page reachable, and nothing else in the app references it, so this
   * assertion is the only thing standing between a config tidy-up and a silently lost 404 page.
   * tests/e2e/alone-error-pages.spec.ts proves the other half — that the page itself renders and that the
   * response still carries status 404.
   */
  it("enables the global 404, which an app with no single root layout cannot get any other way", async () => {
    const config = await loadConfig();
    expect(config.experimental?.globalNotFound).toBe(true);
  });

  /**
   * tests/e2e/alone-error-pages.spec.ts writes two throwing routes into src/app and removes them in
   * `afterAll` — which does not run when the process is killed rather than failed (a full disk, an
   * OOM, a closed terminal). What would survive is a real route whose entire job is to throw a 500
   * on first render, with no NODE_ENV gate; it type-checks, it lints, and nothing else in the repo
   * references it, so it would ride along in the next `git add .` unnoticed. This case is the alarm:
   * it costs nothing, runs in the same suite as everything else, and turns a silent leftover red.
   */
  it("leaves no e2e crash route behind in src/app", async () => {
    const { readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const roots = ["src/app", "src/app/(platform)", "src/app/(storefront)", "src/app/(preview)"];
    const leftovers: string[] = [];
    for (const root of roots) {
      const entries = await readdir(join(process.cwd(), root), { withFileTypes: true }).catch(() => []);
      for (const e of entries) if (e.isDirectory() && e.name.startsWith("e2e-error-probe")) leftovers.push(`${root}/${e.name}`);
    }
    expect(leftovers, "a killed Playwright run left its throwing probe route behind — delete it").toEqual([]);
  });
});
