import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoginForm } from "./login-form";

export const metadata = { title: "Log in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <AuthCard title="Log in" subtitle="Continue to your stores">
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <LoginGate searchParams={searchParams} />
      </Suspense>
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        New here? <Link href="/signup" className="text-[var(--p-link)] hover:underline">Create an account</Link>
      </p>
    </AuthCard>
  );
}

async function LoginGate({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" && sp.next.startsWith("/") ? sp.next : undefined;
  if (await getSession()) redirect(next ?? "/stores");
  return <LoginForm next={next} />;
}
