"use client";

import { useLayoutEffect, useState, useTransition } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/lib/action";
import { RATING_LABELS, reviewStatusLabel, type Rating } from "@/lib/commerce/reviews";
import { EditReviewForm } from "@/storefront/components/review-form";
import { withdrawReviewAction } from "./actions";
import { cardClass, linkButtonClass, pillClass } from "./styles";

const CONNECTION_ERROR = "We couldn't reach the store. Check your connection and try again.";

/** One row of Account › Reviews — what the customer wrote, and where it stands with the store. */
export type MyReviewView = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  status: string;
  createdAt: string;
  product: { id: string; title: string; handle: string };
};

/**
 * What each status means **to the person who wrote the review**, which is not what it means to staff.
 * "Hidden" is the one worth being careful about: the store has decided not to show it, and saying so
 * plainly is better than a badge that only makes sense from behind the admin.
 */
const STATUS_NOTE: Record<string, string> = {
  PENDING: "Waiting for the store to approve it.",
  PUBLISHED: "Showing on the product page.",
  HIDDEN: "The store isn't showing this review.",
};

const dateLabel = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

/**
 * The reviews this customer has written: read them, rewrite one, or take one back.
 *
 * Editing reuses the storefront's own `ReviewForm` in its `existing` mode rather than a second form,
 * so a rewrite is held to exactly the limits the first draft was. Withdrawing asks first and says what
 * it costs, because it deletes the row — that is also what lets the customer write a fresh review of
 * the same product, which the confirmation says out loud.
 */
export function ReviewList({ reviews, base }: { reviews: MyReviewView[]; base: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // an open form or withdraw prompt is transient: close it when navigation hides this page
  useLayoutEffect(
    () => () => {
      setEditing(null);
      setConfirming(null);
      setError(null);
    },
    [],
  );

  const act = (work: () => Promise<ActionResult<unknown>>) =>
    start(async () => {
      setError(null);
      try {
        const res = await work();
        if (!res.ok) setError(res.error);
        else setConfirming(null);
      } catch {
        setError(CONNECTION_ERROR);
      }
    });

  if (reviews.length === 0) {
    return <p className="opacity-70">You haven&apos;t written any reviews yet. Reviews you write while you&apos;re logged in show up here.</p>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}

      <ul className={cn("space-y-4", pending && "opacity-70")} aria-label="Your reviews">
        {reviews.map((review) => (
          <li key={review.id} data-my-review className={cn(cardClass, "p-5 sm:p-6")}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <Link href={`${base}/products/${review.product.handle}`} className="font-medium underline-offset-4 hover:underline">
                {review.product.title}
              </Link>
              <span className="text-xs opacity-60">{dateLabel(review.createdAt)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>
                {review.rating} — {RATING_LABELS[review.rating as Rating] ?? ""}
              </span>
              <span className={pillClass} data-review-status>
                {reviewStatusLabel(review.status)}
              </span>
              <span className="text-xs opacity-60">{STATUS_NOTE[review.status] ?? ""}</span>
            </div>

            {editing === review.id ? (
              <div className="mt-5">
                <h2 className="mb-4 text-lg font-medium">Edit your review</h2>
                <EditReviewForm
                  existing={{ id: review.id, rating: review.rating, title: review.title, body: review.body, authorName: review.authorName }}
                  onDone={() => setEditing(null)}
                />
              </div>
            ) : (
              <>
                {review.title && <p className="mt-3 font-medium">{review.title}</p>}
                <p className="mt-1 text-sm leading-relaxed whitespace-pre-line opacity-90">{review.body}</p>
                {confirming === review.id ? (
                  <div className="mt-4 space-y-3 text-sm">
                    <p className="font-medium">Remove this review?</p>
                    <p className="opacity-70">This can&apos;t be undone. You&apos;ll be able to write a new review of {review.product.title}.</p>
                    <div className="flex gap-3">
                      <button type="button" className="sf-button-secondary" disabled={pending} onClick={() => act(() => withdrawReviewAction(review.id))}>
                        Remove
                      </button>
                      <button type="button" className={linkButtonClass} disabled={pending} onClick={() => setConfirming(null)}>
                        Keep it
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 flex gap-4">
                    <button
                      type="button"
                      className={linkButtonClass}
                      disabled={pending}
                      onClick={() => {
                        setEditing(review.id);
                        setConfirming(null);
                        setError(null);
                      }}
                    >
                      Edit
                    </button>
                    <button type="button" className={linkButtonClass} disabled={pending} onClick={() => setConfirming(review.id)}>
                      Remove
                    </button>
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
