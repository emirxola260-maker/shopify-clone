import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { admin as adminPlugin, emailOTP, organization } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { authRateLimitEnabled, authRateLimitStorage } from "@/server/api/rate-limit";
import { ac, roles } from "@/server/permissions";
import { classifyHost, ROOT_DOMAIN, storefrontUrl } from "@/lib/hosts";
import { PLATFORM_NAME } from "@/lib/brand";
import { GOOGLE_REFUSALS, googleCredentials } from "@/lib/google-sign-in";
import { safeNextPath } from "@/lib/safe-next";
import { rolesLabel } from "@/server/modules/staff/roles";

const OTP_MINUTES = 5;

type AuthCtx = { headers?: Headers; request?: Request } | undefined;

const hostOf = (ctx: AuthCtx) => ctx?.headers?.get("host") ?? ctx?.request?.headers.get("host") ?? null;

/**
 * The store a storefront request belongs to (customer login runs on the store's own host, so
 * its session cookie never reaches another store or the admin). Null on the platform host.
 */
async function storeForRequest(ctx: AuthCtx) {
  const kind = classifyHost(hostOf(ctx));
  if (kind.kind === "store-subdomain") {
    const org = await db.organization.findUnique({ where: { slug: kind.handle }, select: { slug: true, store: { select: { id: true, name: true } } } });
    return org?.store ? { ...org.store, url: storefrontUrl(org.slug) } : null;
  }
  if (kind.kind === "custom-domain") {
    const domain = await db.domain.findUnique({ where: { host: kind.host }, select: { host: true, verificationStatus: true, store: { select: { id: true, name: true } } } });
    return domain?.verificationStatus === "VERIFIED" ? { ...domain.store, url: `https://${domain.host}` } : null;
  }
  return null;
}

/** Email one-time codes are the storefront customer login; the platform (staff) host doesn't take them. */
const OTP_PATHS = ["/email-otp/", "/sign-in/email-otp", "/forget-password/email-otp"];

/**
 * The mirror image: Sign in with Google is the platform's (merchants and staff), so its endpoints
 * answer only on the platform host. A shopper keeps the login code, and a store's host or custom
 * domain never starts, finishes or links a Google sign-in. The last three read or refresh a linked
 * provider's tokens. While Google is configured, those three and /link-social are switched off on
 * every host (`disabledPaths` below), so this rule is what still answers for them when it is not.
 */
const SOCIAL_PATHS = ["/sign-in/social", "/callback/", "/link-social", "/get-access-token", "/refresh-token", "/account-info"];

/** Where a social sign-in may send the person afterwards; each must be a path on this site. */
const SOCIAL_REDIRECT_FIELDS = ["callbackURL", "errorCallbackURL", "newUserCallbackURL"] as const;

const isProd = process.env.NODE_ENV === "production";

/** Where the verification link lands: a page of ours, not the API endpoint's JSON. */
const VERIFY_EMAIL_PATH = "/verify-email";

/**
 * Point a verification link at that page.
 *
 * Better Auth builds the link itself as `${baseURL}/verify-email?token=…&callbackURL=…`, defaulting
 * the callback to "/" (`sendVerificationEmailFn`, node_modules/better-auth/dist/api/routes/
 * email-verification.mjs). What the callback is decides what the person who clicks sees: with none,
 * the endpoint answers the click in JSON — `{ status: true, user: null }` when it worked and a 401
 * `{"message":"Invalid token"}` when the token had expired — so the first thing a new account saw
 * was a JSON blob. With one it redirects there instead, carrying `?error=<code>` when the token did
 * not verify, which is what src/app/(platform)/verify-email reads.
 *
 * The parameter is **set**, not appended: it is always there already, and two of them would leave
 * which one the endpoint honours to the query parser. A relative path is what the `originCheck`
 * middleware on that route accepts.
 */
function verificationLink(url: string): string {
  try {
    const link = new URL(url);
    link.searchParams.set("callbackURL", VERIFY_EMAIL_PATH);
    return link.toString();
  } catch {
    return url;
  }
}

/** Whether an address may create an account at all; read per request so a test can set it. */
const signupMode = () => process.env.PLATFORM_SIGNUP_MODE ?? "open";

/**
 * Does a staff invitation this address could still accept exist? Case-folded, because nothing folds
 * it on the way in.
 *
 * Deliberately *not* Prisma's `mode: "insensitive"`. That compiles to `email ILIKE $1` with the
 * caller's own address as the **pattern**, so `_` and `%` are wildcards: while any pending
 * invitation existed, `__________@example.com` matched it and the sign-up went through. An
 * authorization decision cannot be made by a glob the attacker writes. The fold happens in SQL
 * instead, `lower()` on both sides — the same rule as the groundwork migration's `lower(email)`
 * indexes — and `expiresAt` is a naive-UTC column, so it is compared against
 * `now() at time zone 'UTC'` rather than a bare `now()`.
 */
async function pendingInvitationFor(email: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "invitation"
    WHERE lower("email") = lower(${email.trim()})
      AND "status" = 'pending'
      AND "expiresAt" > (now() at time zone 'UTC')
    LIMIT 1`;
  return rows.length > 0;
}

type Refusal = { error: string; errorDescription: string };

/**
 * Who may come in through Google (or any OAuth provider added later). Better Auth's
 * `user.validateUserInfo` is the seam, because it is the one place that sees the address Google
 * vouched for *and* fires before anything is written, on all three of the ways a callback can end
 * (node_modules/better-auth/dist/oauth2/link-account.mjs):
 *
 * - `create-user` — nobody has the address yet. It fires inside `internalAdapter.createUser`,
 *   before the insert, so a refusal leaves no user, no account and no session. This is where
 *   invite-only has to bite: a path check in `hooks.before` runs before the callback has talked to
 *   Google and cannot know the address, and the provider's own `disableSignUp` is read once at boot
 *   and cannot let an invited person in.
 * - `link-account` — the address belongs to an existing user and Google is about to be linked to
 *   it. Better Auth has already refused by then unless Google verified the address *and* the local
 *   row's own address is verified (its defaults, kept); it fires before the account row is written.
 * - `sign-in` — Google is already linked. It fires before the tokens are refreshed and the session
 *   is created, so a person whose standing changed since the link (an invitation withdrawn) is
 *   stopped here rather than trusted for having once been let in.
 *
 * The user-creation database hook would not do for the last two: the user already exists, so it
 * never fires. A refusal comes back to the sign-in's errorCallbackURL (/login) as `?error=<code>`.
 */
async function socialSignInRefusal(action: "create-user" | "link-account" | "sign-in", user: { id?: string; email?: string; emailVerified?: boolean }): Promise<Refusal | undefined> {
  if (action === "create-user") {
    // An address Google has not verified proves nothing about who owns it. Left alone, Better Auth
    // would create the account unverified and mail it a verification link, and the row alone would
    // then keep the real owner from signing up with that address.
    if (user.emailVerified !== true) return { error: GOOGLE_REFUSALS.providerEmailUnverified, errorDescription: "Google has not verified this email address." };
    // the same rule as /sign-up/email below: open, or a pending invitation for this very address
    if (signupMode() === "open") return;
    if (typeof user.email === "string" && user.email.trim() && (await pendingInvitationFor(user.email))) return;
    return { error: GOOGLE_REFUSALS.inviteOnly, errorDescription: "Sign-ups are invite only. Ask the platform owner for an invitation." };
  }

  // The person already has a row. The user table holds shoppers too (`kind: "customer"`, made by a
  // store's login code); they have no password and login codes are refused on this host, so a
  // platform session was never theirs to have, and linking by email would hand them one without
  // anybody deciding it. So a customer comes in only as staff — a member of a store (accepting spends
  // the invitation, so membership has to count too), or holding a pending invitation. That holds in
  // open mode as well: open means a stranger may create a new account, not that a shopper's existing
  // one quietly becomes an admin login. (A shopper can still set a password through /forgot-password
  // here; docs/PLAN.md Appendix X lists that as a gap of its own.)
  const row = user.id ? await db.user.findUnique({ where: { id: String(user.id) }, select: { kind: true, email: true, _count: { select: { members: true } } } }) : null;
  if (!row) return { error: "account_unavailable", errorDescription: "This account could not be found." };
  if (row.kind !== "customer" || row._count.members > 0) return;
  if (await pendingInvitationFor(row.email)) return;
  return { error: GOOGLE_REFUSALS.customerAccount, errorDescription: "Customer accounts cannot sign in to the admin." };
}

const google = googleCredentials(process.env);

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(db, { provider: "postgresql" }),
  // the platform, every store subdomain, and the request's own host when it is a store's verified custom domain
  trustedOrigins: async (request) => {
    const origins = [`http://${ROOT_DOMAIN}`, `https://${ROOT_DOMAIN}`, `http://*.${ROOT_DOMAIN}`, `https://*.${ROOT_DOMAIN}`];
    const kind = classifyHost(request?.headers.get("host") ?? null);
    if (kind.kind === "custom-domain") {
      const domain = await db.domain.findUnique({ where: { host: kind.host }, select: { verificationStatus: true } });
      if (domain?.verificationStatus === "VERIFIED") origins.push(`https://${kind.host}`, ...(isProd ? [] : [`http://${kind.host}`]));
    }
    return origins;
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    // A reset proves the mailbox; whoever set the old password may not own it (sign-up needs no
    // verified address). So a reset also ends every session the old password opened. It is the first
    // step /login gives the owner of an address that Google would not link (src/lib/google-sign-in.ts),
    // and without it a squatter's session would outlive the reset and sit on the account Google then
    // links. A session read from the five-minute cookie cache can outlast its row by that much.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: `Reset your ${PLATFORM_NAME} password`,
        html: `<p>Someone asked to reset the password of your ${PLATFORM_NAME} account. Choose a new one with this link (it works for one hour):</p><p><a href="${url}">Reset your password</a></p><p>If this wasn't you, ignore this email; your password stays the same.</p>`,
        text: `Choose a new password for your ${PLATFORM_NAME} account (the link works for one hour): ${url}\n\nIf this wasn't you, ignore this email.`,
      });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      const link = verificationLink(url);
      await sendEmail({
        to: user.email,
        subject: "Verify your email address",
        html: `<p>Welcome! Confirm your email to finish setting up your account:</p><p><a href="${link}">${link}</a></p>`,
      });
    },
  },
  // Sign in with Google, for the platform only, and only when both GOOGLE_CLIENT_ID and
  // GOOGLE_CLIENT_SECRET are set (src/lib/google-sign-in.ts); with neither, there is no provider at all.
  // Linking keeps Better Auth's defaults on purpose — no trustedProviders, requireLocalEmailVerified
  // left on, no allowDifferentEmails — because passwords here need no verified address, so anybody
  // can register somebody else's; linking Google onto that unverified row would give the real
  // owner's Google and the squatter's password the same account.
  socialProviders: google
    ? {
        google: {
          clientId: google.clientId,
          clientSecret: google.clientSecret,
          // a shared computer must not silently sign in whoever used Google on it last
          prompt: "select_account",
          // the pages only use the redirect flow; the endpoint that takes a posted ID token has no caller
          disableIdTokenSignIn: true,
        },
      }
    : undefined,
  // A configured provider also brings /link-social (link Google to the signed-in account),
  // /get-access-token and /refresh-token (hand out or renew the stored Google tokens) and
  // /account-info (ask Google who the account is). No page calls any of them, and they fall under the
  // limiter's default hundred per ten seconds, so they are switched off rather than limited: Better
  // Auth's router answers 404 before any hook, limiter or write. Without a provider they are left as
  // they always were.
  disabledPaths: google ? ["/link-social", "/get-access-token", "/refresh-token", "/account-info"] : undefined,
  // Where an OAuth failure lands when the sign-in's own errorCallbackURL is not known yet (a state
  // that no longer exists, a replayed callback). Without it Better Auth renders its own error page,
  // or in production redirects to `/?error=`, which the platform's home page ignores. Only with Google
  // on: it also redirects /api/auth/error, and /login has nothing to say about a Google that is off.
  onAPIError: google ? { errorURL: "/login" } : undefined,
  user: {
    additionalFields: {
      kind: {
        type: "string",
        required: false,
        defaultValue: "staff", // "staff" | "customer"
        input: false,
      },
    },
    // called for every way a user is created, linked or signed in; only OAuth is judged here, so the
    // password sign-up, a store's login code and the seed are exactly as they were
    validateUserInfo: async ({ user, source }) => (source.method === "oauth" ? socialSignInRefusal(source.action, user) : undefined),
  },
  session: {
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  databaseHooks: {
    user: {
      create: {
        // people who sign up through a storefront's login are customers, never staff
        before: async (user, ctx) => ((await storeForRequest(ctx as AuthCtx)) ? { data: { ...user, kind: "customer" } } : { data: user }),
      },
    },
  },
  advanced: {
    useSecureCookies: isProd,
    // Which address a request came from decides whose rate-limit window it spends. Left alone,
    // Better Auth reads X-Forwarded-For and trusts it only when it holds exactly one entry, so
    // behind a proxy that appends its own hop every caller collapses into one shared `no-trusted-ip`
    // bucket. Vercel writes x-real-ip with the connecting address — the same assumption
    // src/server/api/rate-limit.ts already documents — so it is asked for first.
    ipAddress: { ipAddressHeaders: ["x-real-ip", "x-forwarded-for"] },
  },
  rateLimit: {
    enabled: authRateLimitEnabled(),
    customStorage: authRateLimitStorage,
    // /sign-in/social already falls under Better Auth's /sign-in rule — three in ten seconds, the
    // window /sign-in/email spends — but the way back from Google matched no rule and had the default
    // hundred. Three in thirty seconds is stricter on every axis, and a rule of its own (the storage
    // keys by rule, not by path) so one Google round trip does not spend two of the password
    // window's three.
    customRules: { "/callback/*": { window: 30, max: 3 } },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Store and staff management only runs through the app's server actions (auth.api calls, which
      // carry no request) where the staff module enforces who may grant which role. Over HTTP the
      // organization endpoints would let a member with staff access promote themselves.
      if (ctx.request && ctx.path.startsWith("/organization/")) throw new APIError("FORBIDDEN", { message: "Manage stores and staff from the admin" });
      if (OTP_PATHS.some((p) => ctx.path.startsWith(p)) && !(await storeForRequest(ctx as AuthCtx))) {
        throw new APIError("FORBIDDEN", { message: "Login codes only work on a store's own website" });
      }
      // Stricter than the rule above on purpose: that one asks whether a store is behind the host,
      // this one whether the host is the platform's, so an unknown subdomain or an unverified custom
      // domain is refused too rather than treated as "not a store, so fine".
      if (SOCIAL_PATHS.some((p) => ctx.path.startsWith(p)) && classifyHost(hostOf(ctx as AuthCtx)).kind !== "platform") {
        throw new APIError("FORBIDDEN", { message: "Sign in with Google only works on the platform's own login page" });
      }
      // Better Auth checks these against trustedOrigins, and every store subdomain is one (customers
      // log in there), so an absolute URL on any store's host would pass as a place to come back to.
      // The pages only ever send paths; the endpoint now takes nothing else. `safeNextPath` is at least
      // as strict as Better Auth's own rule for a path (a tab or newline, a backslash, an encoded
      // separator), so this holds by itself where that check is skipped: under test, or if
      // `advanced.disableOriginCheck` is ever set.
      if (ctx.request && (ctx.path === "/sign-in/social" || ctx.path === "/link-social")) {
        const body = ctx.body as Record<string, unknown> | undefined;
        for (const field of SOCIAL_REDIRECT_FIELDS) {
          if (body?.[field] !== undefined && safeNextPath(body[field]) === undefined) {
            throw new APIError("FORBIDDEN", { message: `${field} must be a path on this site` });
          }
        }
      }
      // Invite-only is a page that renders prose instead of the form, which the endpoint behind it
      // never knew about: anyone could POST /api/auth/sign-up/email and get an account (and a
      // verification email at the platform's expense). It cannot be a blanket block, because an
      // invited colleague signs up through exactly this endpoint from the invitation page
      // (accept-invitation/[id]/invitation-actions.tsx), so a pending invitation is the key.
      if (ctx.request && ctx.path.startsWith("/sign-up") && signupMode() !== "open") {
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        const invited = typeof email === "string" && email.trim() ? await pendingInvitationFor(email) : false;
        if (!invited) throw new APIError("FORBIDDEN", { message: "Sign-ups are invite only. Ask the platform owner for an invitation." });
      }
    }),
  },
  plugins: [
    organization({
      ac,
      roles,
      creatorRole: "owner",
      // custom staff roles per store, stored in organizationRole (Settings › Users and permissions)
      dynamicAccessControl: { enabled: true, maximumRolesPerOrganization: 50 },
      allowUserToCreateOrganization: async (user) => {
        if ((process.env.PLATFORM_SIGNUP_MODE ?? "open") === "open") return true;
        return (user as { role?: string }).role === "admin";
      },
      sendInvitationEmail: async ({ email, organization: org, inviter, id, role }) => {
        const url = `${process.env.BETTER_AUTH_URL}/accept-invitation/${id}`;
        const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        await sendEmail({
          to: email,
          subject: `${inviter.user.name} invited you to ${org.name}`,
          html: `<p>You have been invited to join <b>${esc(org.name)}</b> as ${esc(rolesLabel(role))}.</p><p><a href="${url}">Accept invitation</a></p>`,
        });
      },
    }),
    adminPlugin({ defaultRole: "user", adminRoles: ["admin"] }),
    emailOTP({
      otpLength: 6,
      expiresIn: OTP_MINUTES * 60,
      sendVerificationOTP: async ({ email, otp, type }, ctx) => {
        const store = await storeForRequest(ctx);
        // the store's Settings › Notifications subject and intro apply, and the send is logged there
        // (without the code); imported lazily so auth doesn't load the order and email modules up front
        const { sendCustomerLoginCode } = await import("@/server/modules/notifications");
        await sendCustomerLoginCode({ store, email, code: otp, purpose: type, minutes: OTP_MINUTES });
      },
    }),
    nextCookies(), // must be last
  ],
});

export type Session = typeof auth.$Infer.Session;
