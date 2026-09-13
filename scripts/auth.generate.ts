// Schema-only Better Auth config used by `npx auth generate` (no DB import needed).
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { admin as adminPlugin, emailOTP, organization } from "better-auth/plugins";
import { ac, roles } from "../src/server/permissions";

export const auth = betterAuth({
  database: prismaAdapter({} as never, { provider: "postgresql" }),
  emailAndPassword: { enabled: true },
  user: { additionalFields: { kind: { type: "string", required: false, defaultValue: "staff", input: false } } },
  plugins: [
    organization({ ac, roles, creatorRole: "owner" }),
    adminPlugin({ defaultRole: "user", adminRoles: ["admin"] }),
    emailOTP({ sendVerificationOTP: async () => {} }),
  ],
});
