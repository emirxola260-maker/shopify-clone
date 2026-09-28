/**
 * What the deployment must be told, and what it will quietly get wrong if it isn't.
 *
 * Pure on purpose: `checkEnv` takes the environment as an argument and returns a report, so
 * src/instrumentation.ts can decide what to do with it (log during a build, refuse to start a
 * server) and a test can ask about a production env without becoming one.
 *
 * The distinction between the two lists is whether the app can carry on being *correct* without
 * the value. A fatal one has no defensible default — a missing ROOT_DOMAIN makes every request
 * look like an unknown store's custom domain, which renders "this store is currently unavailable"
 * for the whole platform, /login included, with nothing in any log. A warning is a value that
 * falls back to something that works until the day it doesn't: the three signing secrets fall back
 * to BETTER_AUTH_SECRET, so rotating that secret silently invalidates every gift card code,
 * unsubscribe link and stored webhook secret issued before the rotation.
 */

export type EnvReport = {
  /** Problems that make the deployment wrong in ways nothing downstream can report. */
  fatal: string[];
  /** Values that fall back to something workable; the fallback and its cost are named. */
  warnings: string[];
};

type Env = Record<string, string | undefined>;

const isSet = (env: Env, name: string) => Boolean(env[name]?.trim());

/** No defensible default, and production is where a wrong guess is invisible. */
const REQUIRED_IN_PRODUCTION: [name: string, cost: string][] = [
  ["DATABASE_URL", "nothing can be read or written"],
  ["BETTER_AUTH_SECRET", "sessions cannot be signed, and every secret derived from it changes on each boot"],
  ["BETTER_AUTH_URL", "every link in every email, and every auth redirect, points at the wrong origin"],
  ["ROOT_DOMAIN", "every host looks like an unknown store's custom domain, so the whole platform renders the storefront 404"],
];

/** Falls back to BETTER_AUTH_SECRET; pinning it is what survives a rotation of that secret. */
const DERIVED_SECRETS: [name: string, cost: string][] = [
  ["WEBHOOK_SECRET", "every stored endpoint secret becomes undecryptable when BETTER_AUTH_SECRET is rotated"],
  ["CAMPAIGN_SECRET", "every unsubscribe link already delivered stops verifying when BETTER_AUTH_SECRET is rotated"],
  ["GIFT_CARD_SECRET", "every gift card code already issued stops verifying when BETTER_AUTH_SECRET is rotated"],
];

/** The effective file-storage driver, by the same rule as src/server/storage.ts. */
function storageDriver(env: Env): "s3" | "local" {
  if (env.STORAGE_DRIVER === "s3") return "s3";
  return env.NODE_ENV === "production" && env.STORAGE_DRIVER !== "local" ? "s3" : "local";
}

/** Everything wrong with this environment, in one pass, so a fix is one deploy rather than four. */
export function checkEnv(env: Env = process.env): EnvReport {
  const fatal: string[] = [];
  const warnings: string[] = [];
  const production = env.NODE_ENV === "production";

  if (production) {
    for (const [name, cost] of REQUIRED_IN_PRODUCTION) {
      if (!isSet(env, name)) fatal.push(`${name} is not set: ${cost}.`);
    }
    if (!isSet(env, "CRON_SECRET")) {
      warnings.push("CRON_SECRET is not set: /api/cron/jobs refuses every call, so the job queue (emails, webhook retries, campaign sends) never drains.");
    }
    if (!isSet(env, "RESEND_WEBHOOK_SECRET")) {
      warnings.push(
        "RESEND_WEBHOOK_SECRET is not set: /api/email/webhook refuses every call (correctly — it is the only door), so every bounce and spam complaint is discarded and dead addresses keep being mailed.",
      );
    }
    for (const [name, cost] of DERIVED_SECRETS) {
      if (!isSet(env, name)) warnings.push(`${name} is not set and falls back to BETTER_AUTH_SECRET: ${cost}.`);
    }
  }

  // Sign in with Google is optional, so neither half is ever required; one half alone is the mistake
  // worth naming, because it leaves the feature silently off (src/lib/google-sign-in.ts)
  const googleHalves = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;
  const googleSet = googleHalves.filter((name) => isSet(env, name));
  if (googleSet.length === 1) {
    const missing = googleHalves.find((name) => !googleSet.includes(name));
    warnings.push(`${googleSet[0]} is set but ${missing} is not set: Sign in with Google stays off until both are, and /login shows no Google button.`);
  }

  if (storageDriver(env) === "s3") {
    for (const name of ["S3_BUCKET", "S3_PUBLIC_URL"] as const) {
      if (!isSet(env, name)) {
        warnings.push(
          name === "S3_BUCKET"
            ? "STORAGE_DRIVER is s3 but S3_BUCKET is not set: uploads go to a bucket called \"media\", whether or not one exists."
            : "STORAGE_DRIVER is s3 but S3_PUBLIC_URL is not set: every uploaded file gets a public URL starting with \"/\", which no browser can fetch.",
        );
      }
    }
  }

  return { fatal, warnings };
}

/** The host a Postgres connection string points at, or null when it cannot be read. */
export function databaseHost(url: string | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    // an empty hostname is a unix socket, which is as local as it gets
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Is this connection string one that can only be reached from this machine? */
export function isLocalDatabaseHost(host: string | null): boolean {
  if (host === null) return false;
  if (host === "" || host === "localhost" || host === "::1" || host === "[::1]") return true;
  return host.endsWith(".localhost") || /^127\./.test(host);
}

/**
 * Why `pnpm db:seed` must not run here, or null when it may.
 *
 * The seed writes a known owner (owner@example.com / password123) with `role: "admin"` — the one
 * role that may create stores even in invite-only mode. Pointed at a real database that is an
 * account anyone who has read the repo can log in with, so the guard is on the connection rather
 * than on anybody remembering which shell they are in.
 */
export function seedRefusalReason(env: Env = process.env): string | null {
  if (env.ALLOW_PRODUCTION_SEED === "1" || env.ALLOW_PRODUCTION_SEED === "true") return null;
  const url = env.DIRECT_URL ?? env.DATABASE_URL;
  const host = databaseHost(url);
  const insist = "Set ALLOW_PRODUCTION_SEED=1 to override.";
  if (env.NODE_ENV === "production") return `Refusing to seed with NODE_ENV=production (database host ${host ?? "unknown"}). ${insist}`;
  if (host === null) return `Refusing to seed: no readable DIRECT_URL or DATABASE_URL to check${url ? ` (got "${url}")` : ""}. ${insist}`;
  if (!isLocalDatabaseHost(host)) return `Refusing to seed a database that is not on this machine: ${host}. ${insist}`;
  return null;
}
