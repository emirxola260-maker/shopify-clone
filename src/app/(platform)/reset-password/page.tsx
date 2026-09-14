import Link from "next/link";
import { Suspense } from "react";
import { AuthCard } from "@/components/platform/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata = { title: "Choose a new password" };

export default function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  return (
    <AuthCard title="Choose a new password">
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <ResetGate searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

async function ResetGate({ searchParams }: Pick<PageProps<"/reset-password">, "searchParams">) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token : null;
  if (!token || sp.error) {
    return (
      <div className="space-y-3 text-sm">
        <p>This reset link is invalid or has expired.</p>
        <Link href="/forgot-password" className="text-[var(--p-link)] hover:underline">
          Send a new link
        </Link>
      </div>
    );
  }
  return <ResetPasswordForm token={token} />;
}
