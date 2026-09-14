"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { COMMENT_MAX } from "@/lib/customers/schemas";
import { cn } from "@/lib/utils";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { addCommentAction } from "../actions";
import type { TimelineEntryView } from "./types";

/** Customer timeline: staff comment box, then events and placed orders newest first, grouped by day. */
export function Timeline({
  handle,
  customerId,
  entries,
  canWrite,
  todayLabel,
  yesterdayLabel,
}: {
  handle: string;
  customerId: string;
  entries: TimelineEntryView[];
  canWrite: boolean;
  todayLabel: string;
  yesterdayLabel: string;
}) {
  const groups: { label: string; entries: TimelineEntryView[] }[] = [];
  for (const e of entries) {
    const label = e.dateLabel === todayLabel ? "Today" : e.dateLabel === yesterdayLabel ? "Yesterday" : e.dateLabel;
    const last = groups.at(-1);
    if (last && last.label === label) last.entries.push(e);
    else groups.push({ label, entries: [e] });
  }

  return (
    <section className="space-y-3" aria-labelledby="customer-timeline-heading">
      <h2 id="customer-timeline-heading" className="px-1 text-sm font-semibold">
        Timeline
      </h2>
      {canWrite && <CommentBox handle={handle} customerId={customerId} />}
      {groups.length === 0 ? (
        <p className="px-1 text-[13px] text-[var(--p-text-subdued)]">No activity yet</p>
      ) : (
        <ol aria-label="Timeline events" className="relative ml-3 space-y-4 border-l-2 border-[var(--p-border-strong)] pb-1 pl-5">
          {groups.map((g) => (
            <li key={g.label}>
              <h3 className="mb-2 text-xs font-semibold text-[var(--p-text-subdued)]">{g.label}</h3>
              <ul className="space-y-2">
                {g.entries.map((e) => (
                  <EntryRow key={e.id} entry={e} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function EntryRow({ entry: e }: { entry: TimelineEntryView }) {
  return (
    <li className="relative" data-critical={e.critical || undefined}>
      <span
        aria-hidden
        className={cn(
          "absolute top-1.5 -left-[27px] size-2.5 rounded-full border-2 border-[var(--p-bg)]",
          e.critical ? "bg-[var(--p-critical)]" : e.kind === "comment" ? "bg-[var(--p-link)]" : "bg-[var(--p-text-subdued)]",
        )}
      />
      {e.kind === "comment" ? (
        <div className="rounded-lg bg-[var(--p-surface)] px-3 py-2 text-[13px] shadow-[var(--p-shadow-card)]">
          <div className="mb-1 flex items-center justify-between gap-3 text-xs text-[var(--p-text-subdued)]">
            <span className="font-medium text-[var(--p-text)]">{e.userName ?? "Staff"}</span>
            <time>{e.timeLabel}</time>
          </div>
          <p className="break-words whitespace-pre-wrap">{e.message}</p>
        </div>
      ) : (
        <div className={cn("flex items-start justify-between gap-3 text-[13px]", e.critical && "rounded-lg border border-[var(--p-critical)]/40 bg-[var(--p-critical-bg)] px-3 py-2 text-[#8e1f0b]")}>
          <p className="flex min-w-0 items-start gap-1.5">
            {e.critical && <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-label="Alert" />}
            <span className="break-words">
              {e.href ? (
                <Link href={e.href} className="text-[var(--p-link)] hover:underline">
                  {e.message}
                </Link>
              ) : (
                e.message
              )}
              {e.userName && <span className="text-[var(--p-text-subdued)]"> · {e.userName}</span>}
            </span>
          </p>
          <time className="shrink-0 text-xs text-[var(--p-text-subdued)]">{e.timeLabel}</time>
        </div>
      )}
    </li>
  );
}

function CommentBox({ handle, customerId }: { handle: string; customerId: string }) {
  const [text, setText] = useState("");
  const { pending, run } = useCustomerAction();
  const id = useId();
  const post = () => run(() => addCommentAction(handle, customerId, text), { success: "Comment posted", onSuccess: () => setText("") });
  return (
    <form
      className="p-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) post();
      }}
    >
      <label htmlFor={id} className="sr-only">
        Comment
      </label>
      <Textarea
        id={id}
        rows={2}
        maxLength={COMMENT_MAX}
        value={text}
        disabled={pending}
        placeholder="Leave a comment..."
        className="resize-y border-none bg-transparent px-1 shadow-none focus-visible:ring-0"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) {
            e.preventDefault();
            post();
          }
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--p-border)] pt-2">
        <span className="text-xs text-[var(--p-text-subdued)]">Only you and other staff can see comments</span>
        <Button type="submit" size="sm" disabled={pending || !text.trim()}>
          {pending ? "Posting…" : "Post"}
        </Button>
      </div>
    </form>
  );
}
