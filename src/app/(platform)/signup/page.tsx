import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { SignupForm } from "./signup-form";

export const metadata = { title: "Create account" };

export default async function SignupPage() {
  if (await getSession()) redirect("/stores");
  const inviteOnly = (process.env.PLATFORM_SIGNUP_MODE ?? "open") !== "open";
  return (
    <AuthCard title="Create an account" subtitle="One account for all your stores">
      {inviteOnly ? (
        <p className="text-sm text-[var(--p-text-subdued)]">Sign-ups are invite only. Ask the platform owner for an invitation.</p>
      ) : (
        <SignupForm />
      )}
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        Already have an account? <Link href="/login" className="text-[var(--p-link)] hover:underline">Log in</Link>
      </p>
    </AuthCard>
  );
}
