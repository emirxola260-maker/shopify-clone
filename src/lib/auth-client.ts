"use client";

import { createAuthClient } from "better-auth/react";
import { adminClient, emailOTPClient, organizationClient } from "better-auth/client/plugins";
import { ac, roles } from "@/server/permissions";

// No baseURL: requests go to the current origin, so the same client works on the
// platform host (staff) and on every storefront host (customers).
export const authClient = createAuthClient({
  plugins: [organizationClient({ ac, roles }), adminClient(), emailOTPClient()],
});

export const { signIn, signUp, signOut, useSession } = authClient;
