import "server-only";
import { createHash } from "node:crypto";
import { db } from "@/server/db";

/**
 * Abuse resistance for the two APIs: fixed one-minute request windows in Postgres, keyed by an
 * opaque string so the same counter serves a token and an anonymous caller.
 *
 * Honest about what it is: a fixed window lets a burst straddle a boundary and reach up to twice
 * the limit, and the in-process short-circuit is per instance. It is a brake on abuse, not a quota
 * guarantee; a leaky bucket is the upgrade path.
 */

export const WINDOW_MS = 60_000;
/** Requests a minute, per token. */
export const ADMIN_LIMIT_PER_MINUTE = 120;
export const STOREFRONT_LIMIT_PER_MINUTE = 600;
/**
 * Failed authentications a minute, per IP hash, so a stolen-token hunt can't hammer the database.
 * Generous on purpose: an integration flipping a token off and retrying must see its 401, not a 429.
 */
export const FAILED_AUTH_PER_MINUTE = 60;
/**
 * Beacon requests a minute per store, per anonymous caller. Each carries up to
 * MAX_EVENTS_PER_REQUEST events, so this is a ceiling on rows, not on page views — and it has to be
 * loose, because without a trusted proxy every caller shares the one "unknown" key (see
 * `anonKeyFromHeaders` below), which on a local run means the whole Playwright suite.
 */
export const EVENTS_LIMIT_PER_MINUTE = 600;

/** Windows older than this are swept away; a row only matters for the minute it counts. */
const SWEEP_AFTER_MS = 3_600_000;
const SWEEP_CHANCE = 0.02;

export type RateResult = { allowed: boolean; limit: number; remaining: number; resetAt: Date; retryAfterSeconds: number };

/** The fixed window an instant falls in: its start, and the boundary where the count resets. */
export function windowFor(at: number | Date, windowMs = WINDOW_MS): { start: Date; resetAt: Date } {
  const ms = at instanceof Date ? at.getTime() : at;
  const startMs = Math.floor(ms / windowMs) * windowMs;
  return { start: new Date(startMs), resetAt: new Date(startMs + windowMs) };
}

/** Counts this instance already knows are spent, so a hammering caller stops costing queries. */
const spent = new Map<string, number>();

function rememberSpent(cacheKey: string, count: number, windowStart: number, windowMs: number) {
  spent.set(cacheKey, count);
  // two windows is all that can still be current; anything older can never be asked about again
  const cutoff = windowStart - 2 * windowMs;
  for (const key of spent.keys()) if (Number(key.slice(key.lastIndexOf("@") + 1)) < cutoff) spent.delete(key);
}

/**
 * Take one slot. The counter moves in a single INSERT … ON CONFLICT … RETURNING: two concurrent
 * requests in the same window cannot both miss the row and turn a legitimate call into a 500.
 */
export async function consume(key: string, limit: number, windowMs = WINDOW_MS): Promise<RateResult> {
  const { start, resetAt } = windowFor(Date.now(), windowMs);
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000));
  const cacheKey = `${key}@${start.getTime()}`;

  const known = spent.get(cacheKey);
  if (known !== undefined && known >= limit) return { allowed: false, limit, remaining: 0, resetAt, retryAfterSeconds };

  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "ApiRateWindow" ("key", "windowStart", "count") VALUES (${key}, ${start}, 1)
    ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "ApiRateWindow"."count" + 1
    RETURNING "count"`;
  const count = Number(rows[0]?.count ?? 1);
  if (count >= limit) rememberSpent(cacheKey, count, start.getTime(), windowMs);
  // a brand new row means the clock moved on: a good moment to clear out what the old ones left
  if (count === 1 && Math.random() < SWEEP_CHANCE) void sweepRateWindows().catch(() => {});

  return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetAt, retryAfterSeconds };
}

export function rateLimitHeaders(result: RateResult): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.floor(result.resetAt.getTime() / 1000)),
  };
}

/** Delete windows nobody can be counting in any more. Also called by /api/cron/jobs. */
export async function sweepRateWindows(olderThanMs = SWEEP_AFTER_MS): Promise<number> {
  const { count } = await db.apiRateWindow.deleteMany({ where: { windowStart: { lt: new Date(Date.now() - olderThanMs) } } });
  return count;
}

/**
 * Does `anonKeyFromHeaders` tell callers apart, or is it one bucket for all of them?
 *
 * The answer decides what a sensible limit *is*, not just how it is counted: 3 a minute is right for
 * one caller and locks out a whole deployment when every anonymous request hashes to "unknown". A
 * caller that cares picks its number off this rather than guessing, the way EVENTS_LIMIT_PER_MINUTE
 * above is loose for exactly this reason.
 */
export function anonKeysArePerCaller(): boolean {
  return trustsForwardingHeaders();
}

/**
 * Is something in front of us known to rewrite the forwarding headers? On Vercel yes, and a
 * self-hosted deployment says so with TRUSTED_PROXY_HEADERS=1. It is read per call rather than
 * once, so a test can stub it.
 */
function trustsForwardingHeaders(): boolean {
  if (process.env.VERCEL) return true;
  const flag = process.env.TRUSTED_PROXY_HEADERS;
  return flag === "1" || flag === "true";
}

/**
 * The counter key for an unauthenticated caller. The address itself is never stored: it is hashed
 * with the app secret and truncated, the same rule the analytics module follows for visitors.
 *
 * Which address to believe matters here, because this window is what a stolen-token hunt runs into.
 * Both headers are written by the caller unless a proxy overwrites them, and `/api` is outside
 * src/proxy.ts's matcher so nothing in the app normalises them: with no trusted proxy declared,
 * X-Forwarded-For is client text end to end — its *last* entry as forgeable as its first — and
 * x-real-ip is a header anyone can send. Believing either would hand a token hunter a fresh window
 * per request, which is the one thing this counter exists to prevent. So the headers are read only
 * where something is known to rewrite them; otherwise every anonymous caller shares "unknown", the
 * conservative end of the trade (one noisy address can spend the window for the rest).
 *
 * Where they are trusted, the platform's own header wins (Vercel sets x-real-ip to the connecting
 * address) and the fallback is the *last* forwarded entry — the hop closest to us, the one a client
 * behind that proxy cannot write.
 */
export function anonKeyFromHeaders(headers: Headers, namespace = "anon"): string {
  const nearest = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
  const ip = (trustsForwardingHeaders() && (headers.get("x-real-ip")?.trim() || nearest)) || "unknown";
  const hash = createHash("sha256")
    .update(`${ip}:${process.env.BETTER_AUTH_SECRET ?? ""}`)
    .digest("hex")
    .slice(0, 32);
  return `${namespace}:${hash}`;
}

/**
 * The same window for a caller we only have `Headers` for — a Server Action has no Request.
 *
 * The namespace is what keeps budgets apart: the default "anon" is the API surface's shared window,
 * which /api/storefront/search already spends at 600 a minute, so a storefront form that counted
 * there would be drowned out by search traffic (and would drown it). A new storefront write picks
 * its own namespace and gets its own counter over the same hashed address.
 */
export function anonKey(request: Request): string {
  return anonKeyFromHeaders(request.headers);
}

export const tokenKey = (tokenId: string) => `token:${tokenId}`;

/** `rule.window` arrives in seconds and is whatever Better Auth matched for the path. */
const authWindowSeconds = (rule: { window: number }) => Math.max(1, Math.round(rule.window));

/**
 * The row an auth window is counted in. Better Auth hands us `{ip}|{path}`
 * (@better-auth/core `createRateLimitKey`), and the path is the caller's, not ours: its limiter runs
 * in `onRequest`, *before* the router matches, so every distinct string under /api/auth — including
 * the ones that 404 — would mint its own key, its own row and its own fresh budget. Storing that
 * verbatim turns an unauthenticated request into a durable write whose cardinality the attacker
 * chooses, and hands them a new sign-in budget for the price of a query string.
 *
 * So only the address survives, and the rule it matched stands in for the path: every unrouted path
 * collapses into one bucket per address, and the paths that share a rule share a bucket (/sign-in
 * and /sign-up are one 3-per-10s window between them, which is stricter than Better Auth's default,
 * never looser). The namespace keeps all of it out of the API tokens' budgets.
 */
export function authRateLimitKey(key: string, rule: { window: number; max: number }): string {
  const pipe = key.indexOf("|");
  const address = pipe === -1 ? key : key.slice(0, pipe);
  return `auth:${address}|w${authWindowSeconds(rule)}m${rule.max}`;
}

/**
 * Better Auth's rate limiter, storing its counters here instead of in its own memory.
 *
 * Its default storage is a per-process Map, which on a serverless deployment gives each instance
 * its own window and forgets every window on a cold start — precisely when a login being hammered
 * would matter. `options.rateLimit.customStorage` is preferred over every built-in storage
 * (node_modules/better-auth/dist/api/rate-limiter/index.mjs:194), and it asks for one atomic
 * consume per request, which is what `consume` above already is. Windows are swept by
 * sweepRateWindows() from the cron route, like every other row in the table.
 *
 * `rule.window` is seconds. The fixed window here is not the rolling one Better Auth describes, so
 * a burst across a boundary can reach twice the max; the same honest caveat as the rest of the file.
 * What is stored is `authRateLimitKey(key, rule)`, not Better Auth's key — see there for why.
 */
export const authRateLimitStorage = {
  async consume(key: string, rule: { window: number; max: number }): Promise<{ allowed: boolean; retryAfter: number | null }> {
    const result = await consume(authRateLimitKey(key, rule), rule.max, authWindowSeconds(rule) * 1000);
    return { allowed: result.allowed, retryAfter: result.allowed ? null : result.retryAfterSeconds };
  },
};

/**
 * Whether Better Auth should apply its limiter at all.
 *
 * Better Auth's own default is "production only", and that is kept — with one addition, because
 * locally the limiter would be worse than useless. Better Auth resolves the caller's address to
 * 127.0.0.1 for every request in development and test (@better-auth/core/dist/utils/ip.mjs
 * `getIP`), so its rule of three sign-ins per ten seconds would be three for the whole machine —
 * and tests/e2e signs in dozens of times a minute. AUTH_RATE_LIMIT=1 turns it on anyway, which is
 * how the suite proves the storage is wired up.
 */
export function authRateLimitEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AUTH_RATE_LIMIT === "1" || env.AUTH_RATE_LIMIT === "true" || env.NODE_ENV === "production";
}

/** Only for tests: forget what this instance believes about spent windows. */
export function resetRateLimitMemory() {
  spent.clear();
}
