"use client";

import { RefreshCw } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Button } from "@/components/ui/button";

export type EmailPreviewData = { subject: string; html: string; to: string };

/**
 * The preview panel both email editors use: Settings › Notifications and Marketing › Campaigns.
 *
 * The email is rendered server-side by the real template and shown in a `sandbox=""` iframe, which
 * is the point of the component — merchant HTML (and, for a campaign, merchant HTML written in a
 * rich-text editor) can never script the admin around it. `sandbox=""` with no tokens means no
 * scripts, no forms, no same-origin access and no top-level navigation.
 *
 * It is a preview of the *template*, not of a mail client: every client strips CSS differently, and
 * nothing here can warn about that.
 */
export function EmailPreview({
  title = "Preview",
  label,
  preview,
  error,
  loading,
  onRefresh,
  note = "sample data",
  height = 560,
  className,
}: {
  title?: string;
  /** what the iframe is called for a screen reader, e.g. the notification's name */
  label: string;
  preview: EmailPreviewData | null;
  error: string | null;
  loading: boolean;
  onRefresh: () => void;
  note?: string;
  height?: number;
  className?: string;
}) {
  return (
    <Card
      title={title}
      className={className}
      actions={
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={onRefresh}>
          <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} aria-hidden /> Refresh
        </Button>
      }
    >
      {error ? (
        <p className="text-[13px] text-[var(--p-critical)]">{error}</p>
      ) : preview ? (
        <div className="space-y-2">
          <p className="text-[13px]" data-email-preview-subject="">
            <span className="text-[var(--p-text-subdued)]">Subject: </span>
            {preview.subject}
          </p>
          <p className="text-xs text-[var(--p-text-subdued)]">
            To {preview.to} · {note}
          </p>
          <iframe title={`${label} preview`} sandbox="" srcDoc={preview.html} style={{ height }} className="w-full rounded-lg border border-[var(--p-border)] bg-white" />
        </div>
      ) : (
        <p className="text-[13px] text-[var(--p-text-subdued)]">Loading the preview…</p>
      )}
    </Card>
  );
}
