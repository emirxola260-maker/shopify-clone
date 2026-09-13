import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { SignupForm } from "./signup-form";

export const metadata = { title: "Create account" };

export default function SignupPage() {
  return (
    <AuthCard title="Create an account" subtitle="One account for all your stores">
      <Suspense fallback={<Skeleton className="h-56 w-full" />}>
        <SignupGate />
      </Suspense>
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        Already have an account? <Link href="/login" className="text-[var(--p-link)] hover:underline">Log in</Link>
      </p>
    </AuthCard>
  );
}

async function SignupGate() {
  if (await getSession()) redirect("/stores");
  const inviteOnly = (process.env.PLATFORM_SIGNUP_MODE ?? "open") !== "open";
  if (inviteOnly) return <p className="text-sm text-[var(--p-text-subdued)]">Sign-ups are invite only. Ask the platform owner for an invitation.</p>;
  return <SignupForm />;
}
