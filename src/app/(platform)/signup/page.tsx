import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { GoogleSignInButton, OrDivider } from "@/components/platform/google-sign-in-button";
import { Skeleton } from "@/components/ui/skeleton";
import { googleSignInEnabled } from "@/lib/google-sign-in";
import { safeNextPath } from "@/lib/safe-next";
import { SignupForm } from "./signup-form";

export const metadata = { title: "Create account" };

export default function SignupPage({ searchParams }: PageProps<"/signup">) {
  return (
    <AuthCard title="Create an account" subtitle="One account for all your stores">
      <Suspense fallback={<Skeleton className="h-56 w-full" />}>
        <SignupGate searchParams={searchParams} />
      </Suspense>
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        Already have an account? <Link href="/login" className="text-[var(--p-link)] hover:underline">Log in</Link>
      </p>
    </AuthCard>
  );
}

async function SignupGate({ searchParams }: Pick<PageProps<"/signup">, "searchParams">) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  if (await getSession()) redirect(next ?? "/stores");
  const inviteOnly = (process.env.PLATFORM_SIGNUP_MODE ?? "open") !== "open";
  // This is the page, not the gate: the endpoint behind the form enforces the same rule in
  // src/server/auth.ts's `hooks.before`, which is what stops a POST straight to /api/auth/sign-up/email.
  // staff invitations have their own sign-up (on the invitation page), so invite-only mode still lets them in
  if (inviteOnly) return <p className="text-sm text-[var(--p-text-subdued)]">Sign-ups are invite only. Ask the platform owner for an invitation.</p>;
  const form = <SignupForm next={next} email={typeof sp.email === "string" ? sp.email.slice(0, 254) : undefined} />;
  // Invite-only never reaches here, so it gets no Google button either; an invited colleague has one
  // on the invitation page, where the address it must match is on screen.
  if (!googleSignInEnabled(process.env)) return form;
  return (
    <>
      <GoogleSignInButton next={next} />
      <OrDivider />
      {form}
    </>
  );
}
