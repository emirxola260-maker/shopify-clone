"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { acceptInvitationAction, declineInvitationAction } from "./actions";

const UNEXPECTED = "Something went wrong. Try again.";

/** Accept (then open the store) or decline, as the invited account. */
export function AcceptInvitation({ invitationId, storeName }: { invitationId: string; storeName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const answer = (accept: boolean) =>
    start(async () => {
      setError(null);
      try {
        if (accept) {
          const res = await acceptInvitationAction(invitationId);
          if (!res.ok) return setError(res.error);
          toast.success(`Welcome to ${storeName}`);
          router.push(`/store/${res.data.handle}`);
          return;
        }
        const res = await declineInvitationAction(invitationId);
        if (!res.ok) return setError(res.error);
        toast.success("Invitation declined");
        router.refresh();
      } catch {
        setError(UNEXPECTED);
      }
    });

  return (
    <div className="space-y-2">
      {error && (
        <p role="alert" className="text-sm text-[var(--p-critical)]">
          {error}
        </p>
      )}
      <Button type="button" className="w-full" disabled={pending} onClick={() => answer(true)}>
        {pending ? "Joining…" : "Accept invitation"}
      </Button>
      <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={() => answer(false)}>
        Decline
      </Button>
    </div>
  );
}

/** New account for the invited address (the email can't be changed: the invitation is tied to it). */
export function InviteSignupForm({ email }: { email: string }) {
  const router = useRouter();
  const uid = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        start(async () => {
          setError(null);
          const { error } = await authClient.signUp.email({ name: String(form.get("name")).trim(), email, password: String(form.get("password")) });
          if (error) return setError(error.message ?? "Could not create the account");
          // the page re-renders with the new session and offers the Accept button
          router.refresh();
        });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-name`}>Full name</Label>
        <Input id={`${uid}-name`} name="name" autoComplete="name" required maxLength={100} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-email`}>Email</Label>
        <Input id={`${uid}-email`} type="email" value={email} readOnly aria-readonly className="bg-[var(--p-surface-secondary)]" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-password`}>Password</Label>
        <Input id={`${uid}-password`} name="password" type="password" autoComplete="new-password" required minLength={8} />
        <p className="text-xs text-[var(--p-text-subdued)]">At least 8 characters.</p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--p-critical)]">
          {error}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
    </form>
  );
}

/** Log out of the wrong account and come back to the same invitation link. */
export function SwitchAccountButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      className="w-full"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await authClient.signOut();
          router.refresh();
        })
      }
    >
      {pending ? "Logging out…" : "Log out and continue"}
    </Button>
  );
}
