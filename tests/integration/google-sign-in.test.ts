import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Sign in with Google, driven through `auth.handler` exactly as a browser drives it: POST
 * /sign-in/social mints the state (a verification row plus a signed cookie) and names Google's
 * authorize URL; the test then plays Google and comes back to GET /callback/google with that state,
 * that cookie and a code.
 *
 * Google itself is the one thing stubbed. On the redirect path the installed provider
 * (@better-auth/core/dist/social-providers/google.mjs) makes exactly one network call — the code
 * exchange, a form POST to https://oauth2.googleapis.com/token — and then reads the person from the
 * `id_token` in that answer with `decodeJwt`, which checks no signature: the token came straight from
 * Google over TLS, so there is nothing to verify it against. An unsigned token therefore *is* what the
 * real one looks like to this code. The stub is as strict as Google about the exchange itself (see
 * `tokenEndpoint`), so a flow that sent the wrong verifier or redirect URI fails here as it would
 * there. Every other fetch throws, so a path that tried to reach Google's certificates or a mail
 * provider would fail here loudly instead of quietly going to the network.
 *
 * The two variables are read when src/server/auth.ts builds `auth`, so they are set before the
 * import. So is the rate limiter, which is off outside production: every flow below spends its own
 * address, the way tests/integration/platform-hardening.test.ts keeps its windows apart.
 */
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "shopcraft-test.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "not-a-real-client-secret";
  process.env.AUTH_RATE_LIMIT = "1";
});

// Nothing on these paths should mail anybody; if something ever does, `sent` says so, and no file
// lands under .data/mail
const sent = vi.hoisted(() => [] as unknown[]);
vi.mock("@/server/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/email")>()),
  sendEmail: async (message: unknown) => {
    sent.push(message);
  },
}));

import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { authRateLimitKey, windowFor } from "@/server/api/rate-limit";
import { createTestStore } from "../support/fixtures";

const run = randomUUID().slice(0, 8);
const BASE = process.env.BETTER_AUTH_URL ?? "http://localhost:3210";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
/** What Google is told to come back to, and so the only redirect_uri its token endpoint accepts. */
const CALLBACK_URI = new URL("/api/auth/callback/google", BASE).href;
const originalSignupMode = process.env.PLATFORM_SIGNUP_MODE;

/** The rules a request here can land under; afterAll takes every window back. */
const RULES = [
  { window: 10, max: 3 }, // /sign-in/*, /sign-up/*
  { window: 30, max: 3 }, // /callback/*
  { window: 60, max: 3 }, // /request-password-reset
  { window: 10, max: 100 }, // everything else
];

let ctx: Awaited<ReturnType<typeof createTestStore>>;
let storeHost: string;
let inviterId: string;
const emails: string[] = [];
const states: string[] = [];
const probes: string[] = [];
const rateKeys: string[] = [];

let lastIp = 0;
/** TEST-NET-1: one address per flow, so no case ever spends another's window. */
function nextIp() {
  const ip = `192.0.2.${++lastIp}`;
  for (const rule of RULES) rateKeys.push(authRateLimitKey(`${ip}|/`, rule));
  return ip;
}

function email(label: string) {
  const address = `gs-${label}-${run}@example.com`;
  emails.push(address.toLowerCase());
  return address;
}

/**
 * A marker to write into a redirect field. The state row stores those fields verbatim, so counting
 * the rows that carry it is how a case proves a refused start wrote no state at all.
 */
function probe() {
  const marker = randomUUID();
  probes.push(marker);
  return marker;
}

const stateRows = (marker: string) => db.verification.count({ where: { value: { contains: marker } } });

type Profile = { sub: string; email: string; email_verified: boolean; name: string };

const profileFor = (address: string, over: Partial<Profile> = {}): Profile => ({
  sub: `g-${randomUUID()}`,
  email: address,
  email_verified: true,
  name: "Google Person",
  ...over,
});

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An id_token shaped like Google's; see the header for why an unsigned one is faithful here. */
function idTokenFor(profile: Profile) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID, iat: now, exp: now + 3600, ...profile };
  return [b64url({ alg: "RS256", kid: "test", typ: "JWT" }), b64url(claims), "not-a-signature"].join(".");
}

/** What "Google" issued for the next exchange: who signed in, the code, and the PKCE challenge it was shown. */
type GoogleTurn = { profile: Profile; code: string; challenge: string };
let googleTurn: GoogleTurn | null = null;

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/**
 * Google's token endpoint, refusing what the real one refuses. The code has to be the one it issued,
 * the `code_verifier` has to hash to the challenge it was shown in the authorize URL, the
 * `redirect_uri` has to be the one it was given, and the client has to identify itself — the real
 * endpoint answers `invalid_grant` or `invalid_client` otherwise, and the person lands on /login.
 * Without this, a flow that lost its verifier or sent a different redirect URI would still sign in.
 */
function tokenEndpoint(init: RequestInit | undefined): Response {
  const refuse = (error: string, status = 400) => Response.json({ error }, { status });
  if (init?.method !== "POST") return refuse("invalid_request");
  if (!new Headers(init.headers).get("content-type")?.startsWith("application/x-www-form-urlencoded")) return refuse("invalid_request");
  const form = new URLSearchParams(String(init.body ?? ""));
  if (form.get("client_id") !== process.env.GOOGLE_CLIENT_ID || form.get("client_secret") !== process.env.GOOGLE_CLIENT_SECRET) return refuse("invalid_client", 401);
  if (form.get("grant_type") !== "authorization_code") return refuse("unsupported_grant_type");
  if (form.get("redirect_uri") !== CALLBACK_URI) return refuse("invalid_grant");
  const turn = googleTurn;
  if (!turn || form.get("code") !== turn.code) return refuse("invalid_grant");
  const verifier = form.get("code_verifier");
  if (!verifier || s256(verifier) !== turn.challenge) return refuse("invalid_grant");
  googleTurn = null; // a code is good once
  return Response.json({
    access_token: `ya29.test-${randomUUID()}`,
    expires_in: 3599,
    token_type: "Bearer",
    scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
    id_token: idTokenFor(turn.profile),
  });
}

const cookieHeader = (setCookies: string[]) => setCookies.map((c) => c.split(";")[0]).join("; ");

const hasSessionCookie = (cookies: string[]) => cookies.some((c) => /^(__Secure-)?better-auth\.session_token=[^;]+/.test(c));

type Started = { status: number; url?: string; state?: string; cookie: string; ip: string; body: unknown };

/** POST /sign-in/social as the button does; any state it mints is recorded for cleanup. */
async function startGoogle(body: Record<string, unknown> = {}, headers: Record<string, string> = {}, ip = nextIp()): Promise<Started> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": ip, ...headers },
      body: JSON.stringify({ provider: "google", callbackURL: "/stores", errorCallbackURL: "/login", ...body }),
    }),
  );
  const cookie = cookieHeader(response.headers.getSetCookie());
  const parsed = (await response.json().catch(() => null)) as { url?: string } | null;
  const url = parsed?.url;
  const state = url ? (new URL(url).searchParams.get("state") ?? undefined) : undefined;
  if (state) states.push(state);
  return { status: response.status, url, state, cookie, ip, body: parsed };
}

/** A start that must succeed, for the cases about what happens after it. */
async function beginGoogle(body: Record<string, unknown> = {}): Promise<Started> {
  const start = await startGoogle(body);
  if (start.status !== 200 || !start.state) throw new Error(`/sign-in/social answered ${start.status}: ${JSON.stringify(start.body)}`);
  return start;
}

/** Play Google: `profile` signs in, and a code is issued bound to the challenge this start showed it. */
function googleSignsIn(start: Started, profile: Profile) {
  const code = randomUUID();
  googleTurn = { profile, code, challenge: new URL(start.url!).searchParams.get("code_challenge") ?? "" };
  return code;
}

type Landed = { status: number; location: string; error: string | null; cookies: string[] };

/** GET /callback/google with the start's state and cookie, as the browser does when Google sends it back. */
async function comeBack(start: Started, code: string, headers: Record<string, string> = {}): Promise<Landed> {
  const back = await auth.handler(
    new Request(`${BASE}/api/auth/callback/google?code=${code}&state=${encodeURIComponent(start.state!)}`, {
      headers: { cookie: start.cookie, "x-real-ip": start.ip, ...headers },
    }),
  );
  const location = back.headers.get("location") ?? "";
  const error = location ? new URL(location, BASE).searchParams.get("error") : null;
  return { status: back.status, location, error, cookies: back.headers.getSetCookie() };
}

/** The whole round trip: start, let "Google" answer with this profile, come back with the state. */
async function signInWithGoogle(profile: Profile, body: Record<string, unknown> = {}): Promise<Landed> {
  const start = await beginGoogle(body);
  return comeBack(start, googleSignsIn(start, profile));
}

/** What a sign-in left behind for this address and this Google account. */
async function footprint(address: string, sub: string) {
  const user = await db.user.findUnique({ where: { email: address.toLowerCase() }, select: { id: true, kind: true, emailVerified: true } });
  const google = await db.account.findFirst({ where: { providerId: "google", accountId: sub }, select: { userId: true } });
  const sessions = user ? await db.session.count({ where: { userId: user.id } }) : 0;
  return { user, google, sessions };
}

const NOTHING = { user: null, google: null, sessions: 0 };

/** Somebody who signed up with a password; `emailVerified` is the whole question for linking. */
async function passwordUser(address: string, emailVerified: boolean) {
  const id = randomUUID();
  const user = await db.user.create({ data: { id, name: "Existing Person", email: address.toLowerCase(), emailVerified, kind: "staff" } });
  await db.account.create({ data: { id: randomUUID(), accountId: id, providerId: "credential", userId: id } });
  return user;
}

/** A shopper created by a store's login code: verified (the code proved the mailbox), no account row. */
async function customerUser(address: string) {
  return db.user.create({ data: { id: randomUUID(), name: "", email: address.toLowerCase(), emailVerified: true, kind: "customer" } });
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

/** A JSON POST to an auth endpoint, from one address, optionally carrying a session. */
function post(path: string, body: unknown, ip: string, headers: Record<string, string> = {}) {
  return auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": ip, ...headers },
      body: JSON.stringify(body),
    }),
  );
}

beforeAll(async () => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== TOKEN_ENDPOINT) throw new Error(`unexpected network call from a test: ${url}`);
    return tokenEndpoint(init);
  });

  ctx = await createTestStore("Google Sign-In");
  // the fixture's store answers at t-<id>.<root>
  storeHost = `t-${ctx.store.id.slice(0, 8)}.localhost:3000`;
  const inviter = await db.user.create({ data: { id: randomUUID(), name: "Owner", email: email("inviter").toLowerCase(), emailVerified: true } });
  inviterId = inviter.id;
  await db.member.create({ data: { id: randomUUID(), organizationId: ctx.store.id, userId: inviter.id, role: "owner", createdAt: new Date() } });
});

afterEach(() => {
  googleTurn = null;
  // no path here mails anybody: not a verification link to an unverified address, not anything
  expect(sent).toEqual([]);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.invitation.deleteMany({ where: { organizationId: ctx.store.id } });
  await db.user.deleteMany({ where: { email: { in: emails } } }); // sessions, accounts and members cascade
  if (states.length) await db.verification.deleteMany({ where: { identifier: { in: states } } });
  for (const marker of probes) await db.verification.deleteMany({ where: { value: { contains: marker } } });
  await db.apiRateWindow.deleteMany({ where: { key: { in: rateKeys } } });
  await ctx.cleanup();
  if (originalSignupMode === undefined) delete process.env.PLATFORM_SIGNUP_MODE;
  else process.env.PLATFORM_SIGNUP_MODE = originalSignupMode;
});

describe("the way in", () => {
  it("sends the person to Google's account chooser, and back to this platform's callback", async () => {
    const marker = probe();
    const start = await startGoogle({ callbackURL: `/stores?probe=${marker}` });
    expect(start.status).toBe(200);
    const url = new URL(start.url!);
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe(process.env.GOOGLE_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK_URI);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    // a shared computer must not sign in whoever used Google on it last
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(start.cookie).toMatch(/better-auth\.state=/);
    // the state is a row of its own, carrying where to come back to — which is what `stateRows` counts
    expect(await stateRows(marker)).toBe(1);
  });

  /**
   * The redirect flow is the only one the pages use. The other door on the same endpoint takes an
   * ID token the caller posts and verifies it against Google's certificates; with no caller it is
   * surface and nothing else, so it is shut (`disableIdTokenSignIn`).
   */
  it("has no door for a posted ID token", async () => {
    const profile = profileFor(email("idtoken"));
    const posted = await startGoogle({ idToken: { token: idTokenFor(profile) } });
    expect(posted.status).toBe(404);
    expect(await footprint(profile.email, profile.sub)).toEqual(NOTHING);
  });

  /**
   * Every store subdomain is a trusted origin to Better Auth (customers log in there), so its own
   * check would take `http://<store>.<root>/…` as a place to come back to. Nothing a visitor sends
   * becomes an absolute redirect: the pages only ever send paths, and the endpoint now insists.
   *
   * Better Auth's own check is off under test (`isTest()` skips it), so the endpoint's gate is all
   * that stands here — which is the point: the tab and newline spellings are "//evil.example" to a
   * browser, which drops both before it reads a URL, and the gate has to know that by itself.
   */
  it("takes only paths on this site as the places to come back to", async () => {
    const marker = probe();
    const marked = { callbackURL: `/stores?probe=${marker}`, errorCallbackURL: `/login?probe=${marker}`, newUserCallbackURL: `/stores?new=1&probe=${marker}` };
    const offSite = [`http://${storeHost}/somewhere`, "//evil.example/stores", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/%2F/evil.example"];
    for (const field of ["callbackURL", "errorCallbackURL", "newUserCallbackURL"] as const) {
      for (const value of offSite) {
        const start = await startGoogle({ ...marked, [field]: value });
        expect(start.status, `${field} ${JSON.stringify(value)}`).toBe(403);
        expect(start.state, `${field} ${JSON.stringify(value)}`).toBeUndefined();
      }
    }
    // and not one of those starts left a state behind
    expect(await stateRows(marker)).toBe(0);
  });
});

describe("who gets an account", () => {
  it("creates a staff account with a verified address and signs it in, while sign-ups are open", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const profile = profileFor(email("open"));
    const back = await signInWithGoogle(profile);

    expect(back.status).toBe(302);
    expect(back.location).toBe("/stores");
    expect(hasSessionCookie(back.cookies)).toBe(true);
    const { user, google, sessions } = await footprint(profile.email, profile.sub);
    expect(user).toMatchObject({ kind: "staff", emailVerified: true });
    expect(google?.userId).toBe(user!.id);
    expect(sessions).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it("creates nothing for an address nobody invited, and sends the person to /login saying why", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const profile = profileFor(email("stranger"));
    const back = await signInWithGoogle(profile);

    expect(back.status).toBe(302);
    expect(new URL(back.location, BASE).pathname).toBe("/login");
    expect(back.error).toBe("signup_invite_only");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    expect(await footprint(profile.email, profile.sub)).toEqual(NOTHING);
    expect(sent).toHaveLength(0);
  });

  it("lets an invited address in, whatever case either side is written in", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const address = email("MixedCase");
    await invite(address.toUpperCase());
    const profile = profileFor(address);
    const back = await signInWithGoogle(profile);

    expect(back.location).toBe("/stores");
    expect(hasSessionCookie(back.cookies)).toBe(true);
    const { user, google, sessions } = await footprint(address, profile.sub);
    expect(user).toMatchObject({ kind: "staff", emailVerified: true });
    expect(google?.userId).toBe(user!.id);
    expect(sessions).toBe(1);
  });

  /**
   * The gate compares with lower() = lower(), never ILIKE, so an address is never a pattern. Both
   * addresses below would have matched the invitation under `ILIKE $email`: underscores the length
   * of its local part, and a `%` standing in for all but its last segment.
   */
  it("reads `_` and `%` in an address as themselves, not as a pattern", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const invited = email("wild");
    await invite(invited);
    const local = invited.split("@")[0];

    for (const borrowed of [`${"_".repeat(local.length)}@example.com`, `%-${run}@example.com`]) {
      emails.push(borrowed);
      const profile = profileFor(borrowed);
      const back = await signInWithGoogle(profile);
      expect(back.error, borrowed).toBe("signup_invite_only");
      expect(await footprint(borrowed, profile.sub), borrowed).toEqual(NOTHING);
    }
    // and the invitation they tried to borrow is still unspent
    expect(await db.user.findUnique({ where: { email: invited } })).toBeNull();
  });

  it("refuses an address Google has not verified, and creates nothing for it", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const profile = profileFor(email("google-unverified"), { email_verified: false });
    const back = await signInWithGoogle(profile);

    expect(back.error).toBe("provider_email_unverified");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    expect(await footprint(profile.email, profile.sub)).toEqual(NOTHING);
    // an unverified address would otherwise have been sent a verification email on sign-up
    expect(sent).toHaveLength(0);
  });

  /**
   * The code exchange is PKCE: the verifier travels in the state row, and Google checks it against the
   * challenge it was shown. A flow that lost or swapped the verifier gets `invalid_grant` from the
   * real Google, so it must get nobody in here either.
   */
  it("lets nobody in when the code exchange is one Google would refuse", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const profile = profileFor(email("bad-exchange"));
    const start = await beginGoogle();
    const row = await db.verification.findFirstOrThrow({ where: { identifier: start.state } });
    await db.verification.update({ where: { id: row.id }, data: { value: JSON.stringify({ ...JSON.parse(row.value), codeVerifier: "v".repeat(128) }) } });

    const back = await comeBack(start, googleSignsIn(start, profile));
    expect(new URL(back.location, BASE).pathname).toBe("/login");
    expect(back.error).toBe("invalid_code");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    expect(await footprint(profile.email, profile.sub)).toEqual(NOTHING);
  });
});

describe("somebody who already has an account", () => {
  it("is linked to Google when both sides verified the address, and stays the same account", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite"; // an existing staff account needs no invitation
    const existing = await passwordUser(email("verified"), true);
    const profile = profileFor(existing.email);
    const back = await signInWithGoogle(profile);

    expect(back.location).toBe("/stores");
    expect(hasSessionCookie(back.cookies)).toBe(true);
    const { user, google, sessions } = await footprint(existing.email, profile.sub);
    expect(user!.id).toBe(existing.id);
    expect(google?.userId).toBe(existing.id);
    expect(sessions).toBe(1);
    expect(await db.user.count({ where: { email: existing.email } })).toBe(1);
  });

  /**
   * requireEmailVerification is off for passwords here, so anyone can register somebody else's
   * address. Linking Google onto that row would give the attacker's password and the real owner's
   * Google the same account, which is Better Auth's default refusal and stays it.
   */
  it("is not linked when its own address was never verified, and gets no session", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const existing = await passwordUser(email("unverified"), false);
    const profile = profileFor(existing.email);
    const back = await signInWithGoogle(profile);

    expect(new URL(back.location, BASE).pathname).toBe("/login");
    expect(back.error).toBe("account_not_linked");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    const { user, google, sessions } = await footprint(existing.email, profile.sub);
    expect(user).toMatchObject({ id: existing.id, emailVerified: false });
    expect(google).toBeNull();
    expect(sessions).toBe(0);
  });

  it("is not linked to a Google account whose address Google has not verified", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const existing = await passwordUser(email("verified-local"), true);
    const profile = profileFor(existing.email, { email_verified: false });
    const back = await signInWithGoogle(profile);

    expect(back.error).toBe("account_not_linked");
    const { google, sessions } = await footprint(existing.email, profile.sub);
    expect(google).toBeNull();
    expect(sessions).toBe(0);
  });

  /**
   * What /login tells the owner of an address somebody else registered with a password, played out
   * in the order it says. The reset has to come first and has to end the squatter's sessions: once the
   * row is verified Google links onto it, and anything that still opens the row — the squatter's
   * password, or a session their sign-up opened — would open the owner's Google-backed account too.
   */
  it("following /login's advice for an unlinked account leaves a squatter with nothing", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const address = email("squatted");
    const squattersPassword = randomUUID();

    // somebody registers the owner's address with a password of their own, and is signed in by it
    expect((await post("/sign-up/email", { name: "Squatter", email: address, password: squattersPassword }, nextIp())).status).toBe(200);
    const row = await db.user.findUniqueOrThrow({ where: { email: address.toLowerCase() } });
    expect(row.emailVerified).toBe(false);
    expect(await db.session.count({ where: { userId: row.id } })).toBe(1);

    // the owner tries Google and is sent back with account_not_linked
    const profile = profileFor(address);
    expect((await signInWithGoogle(profile)).error).toBe("account_not_linked");

    // first: reset the password, through the link mailed to the owner's own inbox
    sent.length = 0; // the squatter's sign-up mailed the owner a welcome link
    const ownerIp = nextIp();
    expect((await post("/request-password-reset", { email: address, redirectTo: "/reset-password" }, ownerIp)).status).toBe(200);
    const mail = sent.find((m): m is { html: string } => typeof m === "object" && m !== null && /\/reset-password\//.test(String((m as { html?: unknown }).html)));
    const token = mail && /\/reset-password\/([^?"&\s]+)/.exec(mail.html)?.[1];
    expect(token).toBeTruthy();
    expect((await post("/reset-password", { token, newPassword: randomUUID() }, ownerIp)).status).toBe(200);
    sent.length = 0;
    // every session the old password opened is gone with it
    expect(await db.session.count({ where: { userId: row.id } })).toBe(0);

    // then verify the address (the link's own round trip is platform-hardening's; here it is the flag it sets)
    await db.user.update({ where: { id: row.id }, data: { emailVerified: true } });
    const linked = await signInWithGoogle(profile);
    expect(linked.location).toBe("/stores");
    const { user, google, sessions } = await footprint(address, profile.sub);
    expect(user!.id).toBe(row.id);
    expect(google?.userId).toBe(row.id);
    expect(sessions).toBe(1); // the owner's, and nobody else's

    // and the squatter's password opens nothing
    expect((await post("/sign-in/email", { email: address, password: squattersPassword }, nextIp())).status).toBe(401);
    expect(await db.session.count({ where: { userId: row.id } })).toBe(1);
  });
});

/**
 * The user table holds shoppers too (`kind: "customer"`, created by a store's login code), and until
 * now none of them could hold a platform session. Linking by email would have changed that without
 * anybody deciding it, so a customer comes in through Google only as staff: invited, or a member.
 */
describe("a storefront customer", () => {
  it("cannot reach the admin through Google while sign-ups are invite only", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const customer = await customerUser(email("customer-invite"));
    const profile = profileFor(customer.email);
    const back = await signInWithGoogle(profile);

    expect(back.error).toBe("customer_account");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    const { user, google, sessions } = await footprint(customer.email, profile.sub);
    expect(user).toMatchObject({ id: customer.id, kind: "customer" });
    expect(google).toBeNull();
    expect(sessions).toBe(0);
  });

  it("cannot while sign-ups are open either", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const customer = await customerUser(email("customer-open"));
    const profile = profileFor(customer.email);
    const back = await signInWithGoogle(profile);

    expect(back.error).toBe("customer_account");
    expect((await footprint(customer.email, profile.sub)).sessions).toBe(0);
  });

  it("comes in once invited as staff, and keeps coming in after accepting", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const customer = await customerUser(email("customer-invited"));
    const invitation = await invite(customer.email);
    const profile = profileFor(customer.email);

    const first = await signInWithGoogle(profile);
    expect(first.location).toBe("/stores");
    expect((await footprint(customer.email, profile.sub)).google?.userId).toBe(customer.id);

    // accepted: the invitation is no longer pending, and the membership is what lets them back in
    await db.invitation.update({ where: { id: invitation.id }, data: { status: "accepted" } });
    await db.member.create({ data: { id: randomUUID(), organizationId: ctx.store.id, userId: customer.id, role: "member", createdAt: new Date() } });
    const again = await signInWithGoogle(profile);
    expect(again.location).toBe("/stores");
    expect((await footprint(customer.email, profile.sub)).sessions).toBe(2);
  });

  it("is shut out again when the invitation is withdrawn, even with Google already linked", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const customer = await customerUser(email("customer-withdrawn"));
    const invitation = await invite(customer.email);
    const profile = profileFor(customer.email);
    expect((await signInWithGoogle(profile)).location).toBe("/stores");

    await db.invitation.update({ where: { id: invitation.id }, data: { status: "canceled" } });
    const back = await signInWithGoogle(profile);
    expect(back.error).toBe("customer_account");
    expect(hasSessionCookie(back.cookies)).toBe(false);
    expect((await footprint(customer.email, profile.sub)).sessions).toBe(1);
  });
});

describe("a store's own host", () => {
  /** The mirror image of the login-code paths, which only answer on a store's host. */
  it("answers 403 to starting or finishing a Google sign-in, on a store subdomain and on a custom domain", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const marker = probe();
    // the custom domain is any host outside the root
    for (const [i, host] of [storeHost, `shop-${run}.example.org`].entries()) {
      const start = await startGoogle({ callbackURL: `/stores?probe=${marker}` }, { host });
      expect(start.status, host).toBe(403);
      expect(start.state, host).toBeUndefined();

      // a round trip begun on the platform cannot be finished on a store's host either, and is refused
      // before Google is asked for anything: an open sign-up would otherwise create this person
      const profile = profileFor(email(`host-${i}`));
      const begun = await beginGoogle();
      const back = await comeBack(begun, googleSignsIn(begun, profile), { host });
      expect(back.status, host).toBe(403);
      expect(await footprint(profile.email, profile.sub), host).toEqual(NOTHING);
    }
    expect(await stateRows(marker)).toBe(0);
  });
});

/**
 * A configured provider also brings /link-social (link Google to the signed-in account),
 * /get-access-token and /refresh-token (hand out or renew the stored Google tokens) and /account-info
 * (ask Google who the account is). No page calls any of them, and the limiter gave them its default
 * hundred per ten seconds, so they are switched off rather than limited: 404 on every host, before any
 * hook, limiter or write.
 */
describe("the provider's account endpoints", () => {
  it("are switched off, even for somebody signed in with Google", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "open";
    const profile = profileFor(email("endpoints"));
    const back = await signInWithGoogle(profile);
    expect(hasSessionCookie(back.cookies)).toBe(true);
    const cookie = cookieHeader(back.cookies);
    const marker = probe();
    const ip = nextIp();

    // no Host header is the platform's, as everywhere in this file
    for (const host of [undefined, storeHost]) {
      const headers: Record<string, string> = host ? { cookie, host } : { cookie };
      const label = host ?? "platform";
      expect((await post("/link-social", { provider: "google", callbackURL: `/stores?probe=${marker}` }, ip, headers)).status, label).toBe(404);
      expect((await post("/get-access-token", { providerId: "google" }, ip, headers)).status, label).toBe(404);
      expect((await post("/refresh-token", { providerId: "google" }, ip, headers)).status, label).toBe(404);
      const info = await auth.handler(new Request(`${BASE}/api/auth/account-info`, { headers: { ...headers, "x-real-ip": ip } }));
      expect(info.status, label).toBe(404);
    }
    // no linking state was minted, and the account Google made is as it was
    expect(await stateRows(marker)).toBe(0);
    expect((await footprint(profile.email, profile.sub)).sessions).toBe(1);
  });
});

describe("the auth rate limiter, on the way back from Google", () => {
  /**
   * /sign-in/social already falls under Better Auth's /sign-in rule (three in ten seconds, the same
   * window as /sign-in/email). The callback matched nothing and had the default hundred; it now has
   * three in thirty seconds of its own. The window is aligned to the wall clock, so a run that
   * straddles a boundary is retried from a fresh address, as in platform-hardening.test.ts.
   */
  it("lets one address come back three times in thirty seconds, and not a fourth", async () => {
    const rule = { window: 30, max: 3 };
    for (;;) {
      const ip = nextIp();
      const startedIn = windowFor(Date.now(), rule.window * 1000).start;
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const response = await auth.handler(new Request(`${BASE}/api/auth/callback/google?code=x&state=gone-${run}-${i}`, { headers: { "x-real-ip": ip } }));
        statuses.push(response.status);
      }
      if (windowFor(Date.now(), rule.window * 1000).start.getTime() !== startedIn.getTime()) continue;

      // the first three are a state nobody minted, sent back to /login; the fourth never reaches it
      expect(statuses.slice(0, 3)).toEqual([302, 302, 302]);
      expect(statuses[3]).toBe(429);
      // counted in the callback's own window, and in nobody else's; the fourth is refused from this
      // process's memory of a spent window (`consume`), so the stored count stops at the limit
      const window = await db.apiRateWindow.findFirst({ where: { key: authRateLimitKey(`${ip}|/`, rule), windowStart: startedIn } });
      expect(window?.count).toBe(3);
      expect(await db.apiRateWindow.count({ where: { key: authRateLimitKey(`${ip}|/`, { window: 10, max: 3 }) } })).toBe(0);
      return;
    }
  });
});

describe("an account made on the server, with no request behind it", () => {
  // prisma/seed.ts makes the demo owner this way, and it is the one caller of its kind. With any
  // `validateUserInfo` configured, Better Auth's createUser refuses to run outside an endpoint
  // context; `auth.api.*` supplies one. This case is what says so, rather than a reading of the library.
  it("is created as before, invite-only or not: the admission rule judges OAuth and nothing else", async () => {
    process.env.PLATFORM_SIGNUP_MODE = "invite";
    const address = email("seeded");
    const created = await auth.api.signUpEmail({ body: { email: address, password: `pw-${randomUUID()}`, name: "Seeded Owner" } });
    expect(created.user.email).toBe(address.toLowerCase());
    expect(await db.user.findUniqueOrThrow({ where: { email: address.toLowerCase() }, select: { kind: true, emailVerified: true } })).toEqual({ kind: "staff", emailVerified: false });
    // the one mail on this path is the verification link a password sign-up has always sent
    expect(sent).toHaveLength(1);
    sent.length = 0;
  });
});

describe("with GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET unset", () => {
  it("has no Google provider, and the rest of auth is as it was before Google", async () => {
    const saved = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    try {
      vi.resetModules();
      const { auth: withoutGoogle } = await import("@/server/auth");
      expect(Object.keys(withoutGoogle.options.socialProviders ?? {})).toEqual([]);

      const marker = probe();
      const response = await withoutGoogle.handler(
        new Request(`${BASE}/api/auth/sign-in/social`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-real-ip": nextIp() },
          body: JSON.stringify({ provider: "google", callbackURL: `/stores?probe=${marker}` }),
        }),
      );
      expect(response.status).toBe(404);
      expect(await stateRows(marker)).toBe(0);

      // Better Auth's own error page, as before: /login has nothing to say about a Google that is not there
      const errorPage = await withoutGoogle.handler(new Request(`${BASE}/api/auth/error?error=state_not_found`, { headers: { "x-real-ip": nextIp() } }));
      expect(errorPage.headers.get("location")).toBeNull();
      const stray = await withoutGoogle.handler(new Request(`${BASE}/api/auth/callback/google?code=x&state=gone-${run}`, { headers: { "x-real-ip": nextIp() } }));
      expect(new URL(stray.headers.get("location") ?? "", BASE).pathname).toBe("/api/auth/error");
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved.id;
      process.env.GOOGLE_CLIENT_SECRET = saved.secret;
    }
  });
});
