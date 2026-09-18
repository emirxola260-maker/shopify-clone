import Link from "next/link";
import { Suspense } from "react";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ResendVerificationForm } from "./resend-form";

export const metadata = { title: "Verify your email" };

/**
 * Where the link in the welcome email lands.
 *
 * Better Auth's `/api/auth/verify-email` does the verifying; this page is its `callbackURL` (set in
 * src/server/auth.ts), which is what turns the endpoint's JSON answer into something a person can
 * read. It has exactly three things to say, and the query string is what distinguishes them: no
 * `error` means the address is verified — and because `autoSignInAfterVerification` is on, a link
 * that was just spent also leaves a session behind, which is how "verified just now" is told apart
 * from "already verified and clicked again"; `TOKEN_EXPIRED` and `INVALID_TOKEN` mean the link is
 * spent or wrong, and get a form that asks for another one.
 *
 * The copy stays honest about what verification is worth here: `requireEmailVerification` is false,
 * so an unverified account still works and the page never implies otherwise.
 */
export default function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  return (
    <AuthCard title="Email verification">
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <VerifyOutcome searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

async function VerifyOutcome({ searchParams }: Pick<PageProps<"/verify-email">, "searchParams">) {
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;

  if (error) {
    return (
      <div className="space-y-4 text-sm">
        <p>
          {error === "TOKEN_EXPIRED"
            ? "That verification link has expired — they only work for an hour."
            : "That verification link is no longer valid. It may have been used already, or copied out of the email in pieces."}
        </p>
        <p className="text-[var(--p-text-subdued)]">Ask for a new one and we&apos;ll send it to the address you signed up with.</p>
        <ResendVerificationForm />
      </div>
    );
  }

  // no error: the endpoint verified the address (or found it already verified) before redirecting
  // here. Only the first of those leaves a session, so only the first can offer the way onward.
  const session = await getSession();
  if (session && !session.user.emailVerified) {
    return (
      <div className="space-y-4 text-sm">
        <p>Your email address hasn&apos;t been verified yet. You can keep using your account meanwhile — verifying only confirms we can reach you.</p>
        <ResendVerificationForm defaultEmail={session.user.email} />
      </div>
    );
  }

  return (
    <div className="space-y-3 text-sm">
      <p>{session ? "Your email address is verified. You're signed in and ready to go." : "This address is already verified, so there's nothing more to do here."}</p>
      <Link href={session ? "/stores" : "/login"} className="inline-block text-[var(--p-link)] hover:underline">
        {session ? "Go to your stores" : "Log in"}
      </Link>
    </div>
  );
}
