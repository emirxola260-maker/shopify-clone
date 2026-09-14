import Link from "next/link";
import { AuthCard } from "@/components/platform/auth-card";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata = { title: "Reset your password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Reset your password" subtitle="We'll email you a link to choose a new password.">
      <ForgotPasswordForm />
      <p className="mt-6 text-center text-sm text-[var(--p-text-subdued)]">
        Remembered it? <Link href="/login" className="text-[var(--p-link)] hover:underline">Log in</Link>
      </p>
    </AuthCard>
  );
}
