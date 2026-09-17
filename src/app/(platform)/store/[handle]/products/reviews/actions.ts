"use server";

import * as z from "zod";
import { requireStore } from "@/server/session";
import { deleteReviews, moderateReviews, replyToReview } from "@/server/modules/reviews";
import { deleteReviewsSchema, moderateReviewsSchema, replyReviewSchema } from "@/lib/schemas/reviews";
import { fail, guarded, parseInput, type ActionResult } from "@/lib/action";

/**
 * Products › Reviews mutations. Every one of them changes what the storefront shows, so every one
 * needs products:write — re-checked here on the server, whatever the page decided to render. The
 * list itself only needs products:read, so a member with read alone sees the reviews and no
 * buttons, and these four still refuse them.
 *
 * guarded() converts only UserError and AuthError, so the input is parsed before the service is
 * called rather than inside it.
 */

const idSchema = z.string().trim().min(1).max(64);

export async function publishReviewsAction(handle: string, ids: string[]): Promise<ActionResult<{ count: number }>> {
  return moderate(handle, ids, "PUBLISHED");
}

export async function hideReviewsAction(handle: string, ids: string[]): Promise<ActionResult<{ count: number }>> {
  return moderate(handle, ids, "HIDDEN");
}

async function moderate(handle: string, ids: string[], status: "PUBLISHED" | "HIDDEN"): Promise<ActionResult<{ count: number }>> {
  const parsed = parseInput(moderateReviewsSchema, { ids, status });
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return moderateReviews(store.id, parsed.data, session.user.id);
  });
}

export async function deleteReviewsAction(handle: string, ids: string[]): Promise<ActionResult<{ count: number }>> {
  const parsed = parseInput(deleteReviewsSchema, { ids });
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return deleteReviews(store.id, parsed.data, session.user.id);
  });
}

export async function replyToReviewAction(handle: string, reviewId: string, body: string | null): Promise<ActionResult<{ id: string; replied: boolean }>> {
  const id = idSchema.safeParse(reviewId);
  if (!id.success) return fail("That review is no longer here");
  const parsed = parseInput(replyReviewSchema, { body });
  if (!parsed.ok) return fail(parsed.error, parsed.fieldErrors);
  return guarded(async () => {
    const { store, session } = await requireStore(handle, { products: ["write"] });
    return replyToReview(store.id, id.data, parsed.data, session.user.id);
  });
}
