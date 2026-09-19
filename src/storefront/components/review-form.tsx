"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { submitProductReviewAction } from "@/storefront/review-actions";
import { reviseReviewAction } from "@/storefront/account/actions";
import { BODY_MAX, HONEYPOT_FIELD, MIN_DWELL_MS, NAME_MAX, RATINGS, RATING_LABELS, TITLE_MAX, type Rating } from "@/lib/commerce/reviews";
import { cn } from "@/lib/utils";

/** A review of this customer's own, when the form is being used to rewrite one rather than write one. */
export type ReviewToEdit = { id: string; rating: number; title: string | null; body: string; authorName: string };

/** What the fields below hand back to whichever action is behind them. */
type ReviewValues = { rating: Rating | null; title: string; body: string; authorName: string; email: string; honeypot: string; elapsedMs: number | null };

/** Either action's answer, flattened: a message to show, or nothing to show and the form closes. */
type Submitted = { ok: true; message: string | null } | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

/**
 * "Write a review" on the product page, following password-form.tsx: a client component that calls
 * a Server Action and shows what came back.
 *
 * Two of its fields are not for the visitor. `website` is a honeypot — hidden from sight *and*
 * from screen readers, never autofilled — and a form that has been on screen for less than
 * MIN_DWELL_MS is a script rather than a reader. Both are decided on the server; the form just
 * reports them honestly, and a submission caught by either is answered exactly like a real one.
 *
 * Nothing about the reviewer is pre-filled from a session: attribution happens in the action, from
 * the session itself, where it cannot be typed.
 */
export function ReviewForm({ storeId, productId }: { storeId: string; productId: string }) {
  return (
    <ReviewFields
      existing={null}
      submit={async (v) => {
        const res = await submitProductReviewAction(storeId, productId, {
          rating: v.rating,
          title: v.title,
          body: v.body,
          authorName: v.authorName,
          email: v.email,
          [HONEYPOT_FIELD]: v.honeypot,
          elapsedMs: v.elapsedMs,
        });
        return res.ok ? { ok: true, message: res.data.message } : res;
      }}
    />
  );
}

/**
 * The same three fields, rewriting a review this customer already wrote (Account › Reviews).
 *
 * A second entry point rather than a second form, so a rewrite is held to exactly the limits the
 * first draft was and neither call site has to pass props the other one needs. It is **not** offered
 * on the product page, and that is a Cache Components consequence rather than an omission: that page
 * is a cached render that reads neither cookies nor headers, so it cannot know who is looking at it.
 * This page is behind `requireCustomer` and can.
 *
 * What it does not show: the name and the email address. They are the identity the store's moderation
 * queue trusts, so they are settled when the review is written. The two bot checks go with them —
 * every request that reaches `reviseReviewAction` is carrying a session.
 */
export function EditReviewForm({ existing, onDone }: { existing: ReviewToEdit; onDone?: () => void }) {
  return (
    <ReviewFields
      existing={existing}
      onDone={onDone}
      submit={async (v) => {
        const res = await reviseReviewAction(existing.id, { rating: v.rating, title: v.title, body: v.body });
        // nothing to say afterwards: the action refreshed the page under this form, so closing it
        // reveals the rewritten review with its new status
        return res.ok ? { ok: true, message: null } : res;
      }}
    />
  );
}

function ReviewFields({ existing, onDone, submit }: { existing: ReviewToEdit | null; onDone?: () => void; submit: (values: ReviewValues) => Promise<Submitted> }) {
  // the moment the browser really drew the form; a submission that beats MIN_DWELL_MS never ran it
  const mountedAt = useRef<number | null>(null);
  const [rating, setRating] = useState<Rating | null>(existing && (RATINGS as readonly number[]).includes(existing.rating) ? (existing.rating as Rating) : null);
  const [title, setTitle] = useState(existing?.title ?? "");
  const [body, setBody] = useState(existing?.body ?? "");
  const [authorName, setAuthorName] = useState("");
  const [email, setEmail] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, start] = useTransition();
  // explicit ids rather than a wrapping label: the help line under "Email" would otherwise become
  // part of the field's accessible name
  const uid = useId();
  useEffect(() => {
    mountedAt.current = Date.now();
  }, []);

  if (done) {
    return (
      <p role="status" className="rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_18%,transparent)] px-4 py-6 text-sm">
        {done}
      </p>
    );
  }

  const fieldError = (name: string) => errors[name]?.[0] ?? null;

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await submit({ rating, title, body, authorName, email, honeypot, elapsedMs: mountedAt.current === null ? null : Date.now() - mountedAt.current });
          if (!res.ok) {
            setErrors(res.fieldErrors ?? {});
            setError(res.error);
            return;
          }
          setErrors({});
          setError(null);
          if (res.message === null) onDone?.();
          else setDone(res.message);
        });
      }}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Your rating</legend>
        <div className="flex flex-wrap gap-2">
          {RATINGS.map((value) => (
            <label
              key={value}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-[var(--sf-radius)] border px-3 py-1.5 text-sm",
                rating === value ? "border-[var(--sf-accent)] bg-[color-mix(in_srgb,var(--sf-accent)_12%,transparent)]" : "border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)]",
              )}
            >
              <input type="radio" name="rating" value={value} checked={rating === value} onChange={() => setRating(value)} />
              {value} — {RATING_LABELS[value]}
            </label>
          ))}
        </div>
        {fieldError("rating") && (
          <p role="alert" className="mt-1 text-sm text-[var(--sf-sale)]">
            {fieldError("rating")}
          </p>
        )}
      </fieldset>

      <Text id={`${uid}-title`} label="Headline" value={title} onChange={setTitle} maxLength={TITLE_MAX} error={fieldError("title")} optional />
      <div className="text-sm">
        <label htmlFor={`${uid}-body`} className="mb-1 block font-medium">
          Your review
        </label>
        <textarea
          id={`${uid}-body`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          maxLength={BODY_MAX}
          aria-invalid={Boolean(fieldError("body"))}
          className="w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 py-2 outline-none focus-visible:border-[var(--sf-accent)]"
        />
        {fieldError("body") && (
          <p role="alert" className="mt-1 text-[var(--sf-sale)]">
            {fieldError("body")}
          </p>
        )}
      </div>
      {/*
        The name and the address are the identity the store's moderation queue trusts, so they are
        set once, when the review is written, and are not on the edit form at all — the two bot checks
        go with them, because an edit only reaches the server through a signed-in session.
      */}
      {existing ? (
        <p className="text-sm opacity-70">Shown with your review as {existing.authorName}.</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Text id={`${uid}-name`} label="Name" value={authorName} onChange={setAuthorName} maxLength={NAME_MAX} error={fieldError("authorName")} />
            <Text id={`${uid}-email`} label="Email" value={email} onChange={setEmail} type="email" error={fieldError("email")} help="Only the store sees this." />
          </div>

          {/* Not for people: hidden from sight and from screen readers, and never autofilled. */}
          <div aria-hidden className="absolute left-[-9999px] h-0 w-0 overflow-hidden" data-review-honeypot>
            <label>
              Website
              <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
            </label>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}
      {existing ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="sf-button disabled:opacity-60">
            {busy ? "Saving…" : "Save changes"}
          </button>
          {onDone && (
            <button type="button" className="text-sm underline underline-offset-4 disabled:opacity-50" onClick={onDone} disabled={busy}>
              Cancel
            </button>
          )}
        </div>
      ) : (
        <button type="submit" disabled={busy} className="sf-button disabled:opacity-60">
          {busy ? "Sending…" : "Submit review"}
        </button>
      )}
      <p className="text-xs opacity-70">
        {existing
          ? "An edited review goes back to the store for approval, so it leaves the product page until they publish it again."
          : `Reviews appear once the store has approved them. Please allow at least ${Math.round(MIN_DWELL_MS / 1000)} seconds to write one.`}
      </p>
    </form>
  );
}

function Text({
  id,
  label,
  value,
  onChange,
  maxLength,
  error,
  type = "text",
  optional,
  help,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength?: number;
  error: string | null;
  type?: string;
  optional?: boolean;
  help?: string;
}) {
  return (
    <div className="text-sm">
      <label htmlFor={id} className="mb-1 block font-medium">
        {label}
        {optional && <span className="font-normal opacity-60"> (optional)</span>}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={help && !error ? `${id}-help` : undefined}
        className="w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_25%,transparent)] bg-transparent px-3 py-2 outline-none focus-visible:border-[var(--sf-accent)]"
      />
      {help && !error && (
        <p id={`${id}-help`} className="mt-1 text-xs opacity-70">
          {help}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-[var(--sf-sale)]">
          {error}
        </p>
      )}
    </div>
  );
}
