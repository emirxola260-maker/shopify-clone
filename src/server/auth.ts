import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { admin as adminPlugin, emailOTP, organization } from "better-auth/plugins";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email";
import { ac, roles } from "@/server/permissions";

const rootDomain = process.env.ROOT_DOMAIN ?? "localhost:3000";
const isProd = process.env.NODE_ENV === "production";

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(db, { provider: "postgresql" }),
  trustedOrigins: [
    `http://${rootDomain}`,
    `https://${rootDomain}`,
    `http://*.${rootDomain}`,
    `https://*.${rootDomain}`,
  ],
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Reset your password",
        html: `<p>Click the link to reset your password:</p><p><a href="${url}">${url}</a></p>`,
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
  advanced: {
    useSecureCookies: isProd,
  },
  plugins: [
    organization({
      ac,
      roles,
      creatorRole: "owner",
      allowUserToCreateOrganization: async (user) => {
        if ((process.env.PLATFORM_SIGNUP_MODE ?? "open") === "open") return true;
        return (user as { role?: string }).role === "admin";
      },
      sendInvitationEmail: async ({ email, organization: org, inviter, id }) => {
        const url = `${process.env.BETTER_AUTH_URL}/accept-invitation/${id}`;
        await sendEmail({
          to: email,
          subject: `${inviter.user.name} invited you to ${org.name}`,
          html: `<p>You have been invited to join <b>${org.name}</b> as staff.</p><p><a href="${url}">Accept invitation</a></p>`,
        });
      },
    }),
    adminPlugin({ defaultRole: "user", adminRoles: ["admin"] }),
    emailOTP({
      otpLength: 6,
      expiresIn: 300,
      sendVerificationOTP: async ({ email, otp, type }) => {
        const subject = type === "sign-in" ? `${otp} is your login code` : `${otp} is your verification code`;
        await sendEmail({
          to: email,
          subject,
          html: `<p>Your code is <b style="font-size:20px;letter-spacing:4px">${otp}</b>. It expires in 5 minutes.</p>`,
        });
      },
    }),
    nextCookies(), // must be last
  ],
});

export type Session = typeof auth.$Infer.Session;
