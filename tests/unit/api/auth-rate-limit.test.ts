import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Better Auth's rate limiter, pointed at the same ApiRateWindow table the two HTTP APIs use.
 *
 * What is worth proving is not that a fourth request is refused — Better Auth decides that — but
 * that the count lives in Postgres. Its own default is an in-process Map, which on a serverless
 * deployment means a fresh window per cold start and one counter per instance.
 */

import { db } from "@/server/db";
import { authRateLimitEnabled, authRateLimitKey, authRateLimitStorage, resetRateLimitMemory, windowFor } from "@/server/api/rate-limit";

const RULE = { window: 10, max: 3 }; // Better Auth's own rule for /sign-in and /sign-up
const stored: string[] = [];

afterAll(async () => {
  await db.apiRateWindow.deleteMany({ where: { key: { in: stored } } });
});

/** Better Auth's key for one caller and one path; the address is what keeps a case to itself. */
function betterAuthKey(address: string, path = "/sign-in/email") {
  const key = `${address}|${path}`;
  stored.push(authRateLimitKey(key, RULE));
  return key;
}

/**
 * Spend one address's window: four consumes, then a fifth after this process forgets everything it
 * knew — which is what a cold start is. The window is aligned to the clock, so a run that straddles
 * a boundary would see the count restart; it is retried in the next window rather than left to flake.
 *
 * Each pass takes a fresh address rather than a fresh path, because the path is exactly what the
 * stored key throws away.
 */
async function spendWindow() {
  for (;;) {
    const key = betterAuthKey(`198.51.100.7#${randomUUID()}`);
    resetRateLimitMemory();
    const startedIn = windowFor(Date.now(), RULE.window * 1000).start.getTime();
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await authRateLimitStorage.consume(key, RULE));
    resetRateLimitMemory();
    const afterColdStart = await authRateLimitStorage.consume(key, RULE);
    if (windowFor(Date.now(), RULE.window * 1000).start.getTime() === startedIn) return { key, results, afterColdStart };
  }
}

describe("the auth rate limiter's storage", () => {
  it("allows the rule's max and refuses the next, with a retryAfter", async () => {
    const { results } = await spendWindow();
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.at(-1)!.retryAfter).toBeGreaterThan(0);
    expect(results.at(-1)!.retryAfter).toBeLessThanOrEqual(RULE.window);
    // an allowed request carries no retryAfter at all
    expect(results[0].retryAfter).toBeNull();
  });

  it("counts in Postgres, so the window survives a cold start", async () => {
    const { key, afterColdStart } = await spendWindow();
    // an instance that remembers nothing still finds the window spent
    expect(afterColdStart.allowed).toBe(false);

    const rows = await db.apiRateWindow.findMany({ where: { key: authRateLimitKey(key, RULE) } });
    expect(rows).toHaveLength(1);
    // the fourth of the first four never reached the database: this instance already knew the
    // window was spent (the short-circuit in `consume`), so the row counts max plus the cold one
    expect(rows[0].count).toBe(RULE.max + 1);
    // and it is namespaced, so an auth key can never collide with an API token's window
    expect(authRateLimitKey(key, RULE)).toBe(`auth:${key.split("|")[0]}|w10m3`);
  });

  it("keeps its own window per address", async () => {
    const other = betterAuthKey(`203.0.113.9#${randomUUID()}`);
    expect((await authRateLimitStorage.consume(other, RULE)).allowed).toBe(true);
  });

  /**
   * Better Auth rate-limits in `onRequest`, before its router matches, so the path in the key it
   * hands us is whatever the caller typed — 404s included. Storing that verbatim meant one row and
   * one fresh budget per made-up path: a flood could insert a row per request for an hour, and buy
   * itself an unlimited number of sign-in attempts by varying the path.
   */
  it("gives one address one row however many paths it invents", async () => {
    for (;;) {
      const address = `198.51.100.44#${randomUUID()}`;
      stored.push(authRateLimitKey(`${address}|/x`, RULE));
      resetRateLimitMemory();
      const startedIn = windowFor(Date.now(), RULE.window * 1000).start.getTime();

      for (let i = 0; i < 6; i++) await authRateLimitStorage.consume(`${address}|/zz-${randomUUID()}-${i}`, RULE);
      // and the budget really was shared: six consumes against a max of three is over the line
      const overTheLine = (await authRateLimitStorage.consume(`${address}|/sign-in/email`, RULE)).allowed;
      if (windowFor(Date.now(), RULE.window * 1000).start.getTime() !== startedIn) continue;

      expect(await db.apiRateWindow.findMany({ where: { key: { startsWith: `auth:${address}` } } })).toHaveLength(1);
      expect(overTheLine).toBe(false);
      return;
    }
  });

  it("keeps two rules apart, so a 60s window never spends a 10s one", () => {
    const slow = { window: 60, max: 3 };
    expect(authRateLimitKey("198.51.100.1|/forget-password", slow)).not.toBe(authRateLimitKey("198.51.100.1|/sign-in/email", RULE));
    // an IPv6 address carries colons but no pipe, so the split is still the address
    expect(authRateLimitKey("2001:db8::1|/sign-in/email", RULE)).toBe("auth:2001:db8::1|w10m3");
  });
});

describe("when the limiter is on", () => {
  it("is off by default and on in production or when asked", () => {
    expect(authRateLimitEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(authRateLimitEnabled({ NODE_ENV: "test" })).toBe(false);
    // the e2e suite signs in dozens of times a minute from one address; on the dev server that is
    // every caller sharing one bucket, so the limiter would answer 429 to the suite itself
    expect(authRateLimitEnabled({ NODE_ENV: "production" })).toBe(true);
    expect(authRateLimitEnabled({ NODE_ENV: "development", AUTH_RATE_LIMIT: "1" })).toBe(true);
  });
});
