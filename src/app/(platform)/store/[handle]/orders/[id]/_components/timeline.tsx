"use client";

import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { addCommentAction } from "../actions";
import { useOrderAction } from "../../_lib/use-order-action";
import type { TimelineEventView } from "./types";

const MAX = 2000;

/** Order timeline: staff comment box on top, then every event newest first, grouped by day. */
export function Timeline({
  handle,
  orderId,
  events,
  canWrite,
  todayLabel,
  yesterdayLabel,
}: {
  handle: string;
  orderId: string;
  events: TimelineEventView[];
  canWrite: boolean;
  todayLabel: string;
  yesterdayLabel: string;
}) {
  const groups: { label: string; events: TimelineEventView[] }[] = [];
  for (const e of events) {
    const label = e.dateLabel === todayLabel ? "Today" : e.dateLabel === yesterdayLabel ? "Yesterday" : e.dateLabel;
    const last = groups.at(-1);
    if (last && last.label === label) last.events.push(e);
    else groups.push({ label, events: [e] });
  }

  return (
    <section className="space-y-3" aria-labelledby="order-timeline-heading">
      <h2 id="order-timeline-heading" className="px-1 text-sm font-semibold">
        Timeline
      </h2>
      {canWrite && <CommentBox handle={handle} orderId={orderId} />}
      {groups.length === 0 ? (
        <p className="px-1 text-[13px] text-[var(--p-text-subdued)]">No activity yet</p>
      ) : (
        <ol aria-label="Timeline events" className="relative ml-3 space-y-4 border-l-2 border-[var(--p-border-strong)] pb-1 pl-5">
          {groups.map((g) => (
            <li key={g.label}>
              <h3 className="mb-2 text-xs font-semibold text-[var(--p-text-subdued)]">{g.label}</h3>
              <ul className="space-y-2">
                {g.events.map((e) => (
                  <EventRow key={e.id} event={e} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function EventRow({ event: e }: { event: TimelineEventView }) {
  return (
    <li className="relative" data-critical={e.critical || undefined}>
      <span
        aria-hidden
        className={cn(
          "absolute top-1.5 -left-[27px] size-2.5 rounded-full border-2 border-[var(--p-bg)]",
          e.critical ? "bg-[var(--p-critical)]" : e.comment ? "bg-[var(--p-link)]" : "bg-[var(--p-text-subdued)]",
        )}
      />
      {e.comment ? (
        <div className="rounded-lg bg-[var(--p-surface)] px-3 py-2 text-[13px] shadow-[var(--p-shadow-card)]">
          <div className="mb-1 flex items-center justify-between gap-3 text-xs text-[var(--p-text-subdued)]">
            <span className="font-medium text-[var(--p-text)]">{e.userName ?? "Staff"}</span>
            <time>{e.timeLabel}</time>
          </div>
          <p className="break-words whitespace-pre-wrap">{e.message}</p>
        </div>
      ) : (
        <div
          className={cn(
            "flex items-start justify-between gap-3 text-[13px]",
            e.critical && "rounded-lg border border-[var(--p-critical)]/40 bg-[var(--p-critical-bg)] px-3 py-2 text-[#8e1f0b]",
          )}
        >
          <p className="flex min-w-0 items-start gap-1.5">
            {e.critical && <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-label="Alert" />}
            <span className="break-words">
              {e.message}
              {e.userName && <span className="text-[var(--p-text-subdued)]"> · {e.userName}</span>}
            </span>
          </p>
          <time className="shrink-0 text-xs text-[var(--p-text-subdued)]">{e.timeLabel}</time>
        </div>
      )}
    </li>
  );
}

function CommentBox({ handle, orderId }: { handle: string; orderId: string }) {
  const [text, setText] = useState("");
  const { pending, run } = useOrderAction();
  const id = useId();
  const post = () => run(() => addCommentAction(handle, orderId, text), { success: "Comment posted", onSuccess: () => setText("") });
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
        maxLength={MAX}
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
