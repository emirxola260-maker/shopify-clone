import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { LoginForm } from "./login-form";

export const metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getSession()) redirect(next && next.startsWith("/") ? next : "/stores");
  return (
    <AuthCard title="Log in" subtitle="Continue to your stores">
      <LoginForm next={next} />
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        New here? <Link href="/signup" className="text-[var(--p-link)] hover:underline">Create an account</Link>
      </p>
    </AuthCard>
  );
}
