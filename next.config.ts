import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Every uploaded image is served from exactly one base (src/server/storage.ts `publicUrl`), so the
 * optimizer is pointed at that base instead of at a wildcard: a `**.supabase.co` pattern would let
 * anyone turn this deployment into a free image CDN for any Supabase project on the internet. The
 * two 54321 entries are the local Supabase stack, which is plain http and so unreachable in
 * production anyway.
 */
function parsePublicUrl(raw: string | undefined): URL | null {
  if (!raw?.trim()) return null;
  try {
    return new URL(raw);
  } catch {
    // this file is evaluated before anything else, so a bare `TypeError: Invalid URL` here would
    // kill `next dev` and `next build` without naming the variable or the file — and before
    // src/lib/env.ts ever gets to say anything. Swallowing it into `[]` is not an option either:
    // that would silently 400 every remote image in production.
    throw new Error(`S3_PUBLIC_URL is not a valid absolute URL: ${raw}`);
  }
}

const publicUrl = parsePublicUrl(process.env.S3_PUBLIC_URL);
const bucketPattern =
  publicUrl && (publicUrl.protocol === "https:" || publicUrl.protocol === "http:")
    ? [
        {
          protocol: publicUrl.protocol === "https:" ? ("https" as const) : ("http" as const),
          hostname: publicUrl.hostname,
          ...(publicUrl.port ? { port: publicUrl.port } : {}),
          pathname: `${publicUrl.pathname.replace(/\/+$/, "")}/**`,
        },
      ]
    : [];

/**
 * The policy we would like to enforce, shipped report-only. It cannot be enforced yet: Next injects
 * inline bootstrap scripts, so a real `script-src` needs a per-request nonce, and a nonce cannot be
 * prerendered — this app runs `cacheComponents: true` with partially prerendered shells, so a
 * nonce-based CSP would make every one of them dynamic. Nothing below names an origin the app does
 * not load: Stripe.js is the storefront card form (src/storefront/checkout/card-payment.tsx), the
 * bucket serves images, Google fonts are self-hosted by `next/font`, and there is no analytics.
 */
const reportOnlyCsp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  `img-src 'self' data:${publicUrl ? ` ${publicUrl.origin}` : ""}`,
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // 'unsafe-eval' is the dev bundler only, and is deliberately absent from the production policy
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://js.stripe.com`,
  "connect-src 'self' https://api.stripe.com",
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com",
].join("; ");

/**
 * One rule for every path. `frame-ancestors 'self'` is the enforced half and is safe: the only app
 * iframe is same-origin (the theme editor's /theme-preview) and the email previews are `srcDoc`
 * with `sandbox`, which is not framing at all.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp },
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  poweredByHeader: false,
  /**
   * This app has no src/app/layout.tsx: (platform), (storefront) and (preview) each carry their own
   * root layout, so a plain app/not-found.tsx would have no layout to render inside. `globalNotFound`
   * is the documented remedy for exactly that case — src/app/global-not-found.tsx answers every URL
   * that matches no route at all, and renders its own <html>/<body>.
   */
  experimental: {
    globalNotFound: true,
    // Turbopack's persistent dev cache (.next/dev/cache) stays ON, which is the default, and this
    // comment is here so nobody turns it off again. It grows fast under constant edits and test runs
    // (11 GB in one afternoon, 4.7 GB from a single full Playwright run) and once filled the disk —
    // but with it off the dev server exits cleanly, with no error, about five minutes into the e2e
    // suite, every time. The remedy for the size is to stop the dev server and delete
    // .next/dev/cache between long runs, not to disable the cache.
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      /**
       * A header set here wins over one the route handler put on the same response, so the site-wide
       * CSP above would otherwise throw away the `default-src 'none'` that `/api/files` puts on an
       * SVG to stop it running scripts when it is opened at its own URL. Restated last so it wins,
       * and widened to every served file: these responses are documents only when navigated to
       * directly — as an <img> or <video> subresource a response's own CSP is not consulted at all.
       */
      { source: "/api/files/(.*)", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" }] },
    ];
  },
  images: {
    remotePatterns: [
      ...bucketPattern,
      { protocol: "http", hostname: "127.0.0.1", port: "54321" },
      { protocol: "http", hostname: "localhost", port: "54321" },
    ],
    ...(isDev ? { dangerouslyAllowLocalIP: true } : {}),
  },
};

export default nextConfig;
