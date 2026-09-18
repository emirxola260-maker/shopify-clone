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
import { rolesLabel } from "@/server/modules/staff/roles";

const OTP_MINUTES = 5;

type AuthCtx = { headers?: Headers; request?: Request } | undefined;

/**
 * The store a storefront request belongs to (customer login runs on the store's own host, so
 * its session cookie never reaches another store or the admin). Null on the platform host.
 */
async function storeForRequest(ctx: AuthCtx) {
  const host = ctx?.headers?.get("host") ?? ctx?.request?.headers.get("host") ?? null;
  const kind = classifyHost(host);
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
  user: {
    additionalFields: {
      kind: {
        type: "string",
        required: false,
        defaultValue: "staff", // "staff" | "customer"
        input: false,
      },
    },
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
