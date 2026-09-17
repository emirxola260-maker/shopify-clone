"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { REPLY_MAX, type ReviewStatus } from "@/lib/commerce/reviews";
import type { ActionResult } from "@/lib/action";
import { deleteReviewsAction, hideReviewsAction, publishReviewsAction, replyToReviewAction } from "./actions";

/**
 * The only JavaScript on the reviews list: publish, hide, delete and reply for one row.
 *
 * Rendered only for a member who has products:write — and the four actions check it again on the
 * server, because what a page chose to draw is not a permission. Staff can publish, hide, reply and
 * delete; there is deliberately no way to edit what a customer wrote.
 */
export function ReviewRowActions({ handle, id, status, reply, authorName }: { handle: string; id: string; status: ReviewStatus; reply: string | null; authorName: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState(reply ?? "");

  const run = <T,>(fn: () => Promise<ActionResult<T>>, success: string, after?: () => void) => {
    start(async () => {
      let res: ActionResult<T>;
      try {
        res = await fn();
      } catch {
        toast.error("Something went wrong. Try again.");
        return;
      }
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(success);
      after?.();
      router.refresh();
    });
  };

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {status !== "PUBLISHED" && (
        <Button size="sm" disabled={busy} onClick={() => run(() => publishReviewsAction(handle, [id]), "Review published")}>
          Publish
        </Button>
      )}
      {status !== "HIDDEN" && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => hideReviewsAction(handle, [id]), "Review hidden")}>
          Hide
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => setReplying((v) => !v)} aria-expanded={replying}>
        {reply ? "Edit reply" : "Reply"}
      </Button>
      <Button size="sm" variant="ghost" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setConfirmDelete(true)}>
        Delete
      </Button>

      {replying && (
        <div className="mt-2 w-full space-y-2">
          <Textarea
            value={draft}
            maxLength={REPLY_MAX}
            rows={3}
            aria-label={`Reply to ${authorName}`}
            placeholder="Answer publicly, under the review."
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || draft.trim() === ""} onClick={() => run(() => replyToReviewAction(handle, id, draft), "Reply saved", () => setReplying(false))}>
              Save reply
            </Button>
            {reply && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  run(() => replyToReviewAction(handle, id, null), "Reply removed", () => {
                    setDraft("");
                    setReplying(false);
                  })
                }
              >
                Remove reply
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReplying(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {authorName}&apos;s review?</AlertDialogTitle>
            <AlertDialogDescription>
              This can&apos;t be undone, and it is the only way to remove the reviewer&apos;s email address from your store. Hide the review instead if you only want it off the storefront.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-[var(--p-critical)] hover:bg-[var(--p-critical)]/90" onClick={() => run(() => deleteReviewsAction(handle, [id]), "Review deleted")}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
