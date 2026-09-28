import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { AuthCard } from "@/components/platform/auth-card";
import { GoogleSignInButton, OrDivider } from "@/components/platform/google-sign-in-button";
import { Skeleton } from "@/components/ui/skeleton";
import { googleLoginNotice, googleSignInEnabled } from "@/lib/google-sign-in";
import { safeNextPath } from "@/lib/safe-next";
import { LoginForm } from "./login-form";

export const metadata = { title: "Log in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <AuthCard title="Log in" subtitle="Continue to your stores">
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <LoginGate searchParams={searchParams} />
      </Suspense>
      <p className="mt-4 text-center text-sm">
        <Link href="/forgot-password" className="text-[var(--p-link)] hover:underline">Forgot your password?</Link>
      </p>
      <p className="mt-2 text-center text-sm text-[var(--p-text-subdued)]">
        New here? <Link href="/signup" className="text-[var(--p-link)] hover:underline">Create an account</Link>
      </p>
    </AuthCard>
  );
}

async function LoginGate({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  if (await getSession()) redirect(next ?? "/stores");
  // Read here, after the request-time reads above, so it is the running server's environment and
  // not the build's: adding the two variables to a deployment needs no rebuild to show the button.
  const google = googleSignInEnabled(process.env);
  // what Google's round trip came back with (src/lib/google-sign-in.ts): only our own sentence, and
  // only while Google is switched on, so with it off /login ignores ?error= as it always did
  const notice = googleLoginNotice(process.env, sp.error);
  return (
    <>
      {notice && (
        <p role="alert" className="mb-4 rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-3 py-2 text-sm">
          {notice}
        </p>
      )}
      {google && (
        <>
          <GoogleSignInButton next={next} />
          <OrDivider />
        </>
      )}
      <LoginForm next={next} />
    </>
  );
}
