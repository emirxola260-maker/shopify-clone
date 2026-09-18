import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The front door over HTTP: who may create an account, and how often anyone may try.
 *
 * Both are settings frozen when `betterAuth()` is called, so they are set before the import — the
 * rate limiter especially, which is off everywhere but production precisely so the Playwright
 * suite can sign in as often as it likes.
 */
vi.hoisted(() => {
  process.env.AUTH_RATE_LIMIT = "1";
  process.env.EMAIL_TRANSPORT = "file"; // a sign-up sends a verification email; keep it on disk
});

import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { authRateLimitKey, windowFor } from "@/server/api/rate-limit";
import { createTestStore } from "../support/fixtures";

/** Better Auth's rule for /sign-in and /sign-up, which is also the key these windows land under. */
const SIGN_RULE = { window: 10, max: 3 };

const run = randomUUID().slice(0, 8);
const BASE = process.env.BETTER_AUTH_URL ?? "http://localhost:3210";
const password = "correct horse battery staple";

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let inviterId: string;
const emails: string[] = [];
const rateKeys: string[] = [];

function email(label: string) {
  const address = `ph-${label}-${run}@example.com`;
  emails.push(address);
  return address;
}

/** A sign-up over HTTP, from its own address so one case's window is never another's. */
function signUpRequest(address: string, ip: string) {
  rateKeys.push(authRateLimitKey(`${ip}|/sign-up/email`, SIGN_RULE)); // afterAll takes the row back
  return new Request(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify({ email: address, password, name: "Invited Person" }),
  });
}

async function invite(address: string, over: { status?: string; expiresAt?: Date } = {}) {
  return db.invitation.create({
    data: {
      id: randomUUID(),
      organizationId: ctx.store.id,
      email: address,
      role: "member",
      status: over.status ?? "pending",
      expiresAt: over.expiresAt ?? new Date(Date.now() + 48 * 3600_000),
      inviterId,
    },
  });
}

beforeAll(async () => {
  ctx = await createTestStore("Platform Hardening");
  const inviter = await db.user.create({
    data: { id: randomUUID(), name: "Owner", email: email("inviter"), emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
  });
  inviterId = inviter.id;
  await db.member.create({ data: { id: randomUUID(), organizationId: ctx.store.id, userId: inviter.id, role: "owner", createdAt: new Date() } });
});

afterAll(async () => {
  await db.invitation.deleteMany({ where: { organizationId: ctx.store.id } });
  await db.verification.deleteMany({ where: { OR: emails.map((address) => ({ identifier: { contains: address } })) } });
  await db.user.deleteMany({ where: { email: { in: emails } } }); // sessions and accounts cascade
  await db.apiRateWindow.deleteMany({ where: { key: { in: rateKeys } } });
  await ctx.cleanup();
  delete process.env.PLATFORM_SIGNUP_MODE;
});

const userExists = async (address: string) => Boolean(await db.user.findUnique({ where: { email: address }, select: { id: true } }));

describe("invite-only sign-up", () => {
  it("refuses an address nobody invited, and creates nothing", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const address = email("stranger");
    const response = await auth.handler(signUpRequest(address, "198.51.100.11"));
    expect(response.status).toBe(403);
    expect(await userExists(address)).toBe(false);
  });

  it("lets an invited colleague through, because that is how they accept", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const address = email("invited");
    await invite(address);
    const response = await auth.handler(signUpRequest(address, "198.51.100.12"));
    expect(response.status).toBe(200);
    expect(await userExists(address)).toBe(true);
  });

  it("folds the case of the address, because nothing folds an invitation's", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const address = email("mixedcase");
    await invite(address.toUpperCase());
    expect((await auth.handler(signUpRequest(address, "198.51.100.13"))).status).toBe(200);
  });

  /**
   * The gate used to match with Prisma's `mode: "insensitive"`, which is `ILIKE $1` with the
   * caller's address as the pattern — so `_` was a wildcard and an attacker who knew the invited
   * domain could sign up by padding the local part to the right length. Ten underscores against a
   * ten-character local part is that attack, exactly.
   */
  it("reads the address as a literal, not as a LIKE pattern", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const invited = `ph-wildcard-${run}@example.com`;
    emails.push(invited);
    await invite(invited);

    const local = invited.split("@")[0];
    const wildcard = `${"_".repeat(local.length)}@example.com`;
    emails.push(wildcard);
    const response = await auth.handler(signUpRequest(wildcard, "198.51.100.17"));

    expect(response.status).toBe(403);
    expect(await userExists(wildcard)).toBe(false);
    // and the invitation it tried to borrow is still unspent
    expect(await userExists(invited)).toBe(false);
  });

  it("counts an expired or withdrawn invitation as none at all", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const expired = email("expired");
    await invite(expired, { expiresAt: new Date(Date.now() - 3600_000) });
    expect((await auth.handler(signUpRequest(expired, "198.51.100.14"))).status).toBe(403);

    const cancelled = email("cancelled");
    await invite(cancelled, { status: "canceled" });
    expect((await auth.handler(signUpRequest(cancelled, "198.51.100.15"))).status).toBe(403);
    expect(await userExists(expired)).toBe(false);
    expect(await userExists(cancelled)).toBe(false);
  });

  it("asks nothing of anyone while sign-ups are open", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const address = email("open");
    expect((await auth.handler(signUpRequest(address, "198.51.100.16"))).status).toBe(200);
    expect(await userExists(address)).toBe(true);
  });
});

describe("the auth rate limiter, switched on", () => {
  /**
   * The window is aligned to the wall clock, so four attempts that straddle a boundary would see
   * the count restart and the fourth come back 401 — the same flake tests/unit/api/auth-rate-limit
   * retries around, and the reason the whole sequence is retried from a fresh address here.
   */
  it("refuses the fourth sign-in in ten seconds and writes the window to Postgres", async () => {
    const path = "/sign-in/email";
    const windowMs = 10_000;

    for (;;) {
      const ip = `203.0.113.${55 + Math.floor(Math.random() * 100)}`;
      const key = authRateLimitKey(`${ip}|${path}`, SIGN_RULE);
      rateKeys.push(key);
      const attempt = () =>
        auth.handler(
          new Request(`${BASE}/api/auth${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-real-ip": ip },
            body: JSON.stringify({ email: `nobody-${run}@example.com`, password }),
          }),
        );

      const startedIn = windowFor(Date.now(), windowMs).start.getTime();
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await attempt()).status);
      if (windowFor(Date.now(), windowMs).start.getTime() !== startedIn) continue;

      // Better Auth's own rule for /sign-in is three in ten seconds; the first three are wrong
      // credentials (401), the fourth never reaches the handler
      expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
      expect(statuses.at(-1)).toBe(429);
      // and the count is a row, not a Map in this process: a cold start would not forgive it
      expect(await db.apiRateWindow.count({ where: { key } })).toBe(1);
      return;
    }
  });
});
