import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { admin as adminPlugin, emailOTP, organization } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { ac, roles } from "@/server/permissions";
import { classifyHost, storefrontUrl } from "@/lib/hosts";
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

const rootDomain = process.env.ROOT_DOMAIN ?? "localhost:3000";
const isProd = process.env.NODE_ENV === "production";

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(db, { provider: "postgresql" }),
  // the platform, every store subdomain, and the request's own host when it is a store's verified custom domain
  trustedOrigins: async (request) => {
    const origins = [`http://${rootDomain}`, `https://${rootDomain}`, `http://*.${rootDomain}`, `https://*.${rootDomain}`];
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
      await sendEmail({
        to: user.email,
        subject: "Verify your email address",
        html: `<p>Welcome! Confirm your email to finish setting up your account:</p><p><a href="${url}">${url}</a></p>`,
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
        const storeName = store?.name ?? PLATFORM_NAME;
        const subject = type === "sign-in" ? `${otp} is your ${storeName} login code` : `${otp} is your ${storeName} verification code`;
        const { render } = await import("react-email");
        const { CustomerLoginCodeEmail } = await import("@/emails/templates");
        const element = CustomerLoginCodeEmail({ storeName, storeUrl: store?.url ?? process.env.BETTER_AUTH_URL ?? "", code: otp, minutes: OTP_MINUTES });
        await sendEmail({ to: email, subject, html: await render(element), text: await render(element, { plainText: true }) });
      },
    }),
    nextCookies(), // must be last
  ],
});

export type Session = typeof auth.$Infer.Session;
