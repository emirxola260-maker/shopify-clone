"use client";

import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/utils";
import { updateProfileAction } from "./actions";
import { cardClass, errorTextClass, inputClass, labelTextClass } from "./styles";

type Profile = { firstName: string | null; lastName: string | null; email: string | null; acceptsMarketing: boolean };

const CONNECTION_ERROR = "We couldn't reach the store. Check your connection and try again.";

/** Name and email marketing consent; the email itself is the login and isn't editable here. */
export function ProfileForm({ profile }: { profile: Profile }) {
  const [firstName, setFirstName] = useState(profile.firstName ?? "");
  const [lastName, setLastName] = useState(profile.lastName ?? "");
  const [marketing, setMarketing] = useState(profile.acceptsMarketing);
  const [status, setStatus] = useState<"idle" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const uid = useId();

  // the server's saved values win whenever they change (after a save, or a later visit)
  const [synced, setSynced] = useState(profile);
  if (synced.firstName !== profile.firstName || synced.lastName !== profile.lastName || synced.acceptsMarketing !== profile.acceptsMarketing) {
    setSynced(profile);
    setFirstName(profile.firstName ?? "");
    setLastName(profile.lastName ?? "");
    setMarketing(profile.acceptsMarketing);
  }

  // a "saved" note is stale once navigation hides this page
  const shouldReset = useRef(false);
  useLayoutEffect(
    () => () => {
      if (!shouldReset.current) return;
      shouldReset.current = false;
      setStatus("idle");
      setError(null);
    },
    [],
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      setStatus("idle");
      setError(null);
      try {
        const res = await updateProfileAction({ firstName, lastName, acceptsMarketing: marketing });
        if (!res.ok) {
          setError(res.error);
          setFieldErrors(res.fieldErrors ?? {});
          return;
        }
        setFieldErrors({});
        setStatus("saved");
        shouldReset.current = true;
      } catch {
        setError(CONNECTION_ERROR);
      }
    });
  };

  const text = (name: "firstName" | "lastName", label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <div>
      <label htmlFor={`${uid}-${name}`} className={labelTextClass}>
        {label}
      </label>
      <input
        id={`${uid}-${name}`}
        name={name}
        className={inputClass}
        autoComplete={autoComplete}
        maxLength={100}
        value={value}
        aria-invalid={Boolean(fieldErrors[name])}
        aria-describedby={fieldErrors[name] ? `${uid}-${name}-error` : undefined}
        onChange={(e) => set(e.target.value)}
      />
      {fieldErrors[name] && (
        <span id={`${uid}-${name}-error`} className={errorTextClass}>
          {fieldErrors[name][0]}
        </span>
      )}
    </div>
  );

  return (
    <form noValidate onSubmit={submit} className={cn(cardClass, "max-w-2xl space-y-5 p-5 sm:p-6")}>
      <div className="grid gap-4 sm:grid-cols-2">
        {text("firstName", "First name", firstName, setFirstName, "given-name")}
        {text("lastName", "Last name", lastName, setLastName, "family-name")}
      </div>
      <div>
        <p className={labelTextClass}>Email</p>
        <p className="text-[15px]">{profile.email ?? "—"}</p>
        <p className="mt-1 text-xs opacity-60">You use this email to log in.</p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="acceptsMarketing" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
        Email me with news and offers
      </label>
      {error && (
        <p role="alert" className="text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}
      {status === "saved" && (
        <p role="status" className="text-sm">
          Your profile was updated.
        </p>
      )}
      <button type="submit" className="sf-button disabled:opacity-60" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
