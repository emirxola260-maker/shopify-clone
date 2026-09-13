"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Check, Copy, Mail } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { RecoveryStatus } from "../format";
import { sendRecoveryEmailAction } from "../actions";

async function copyText(text: string, fallback: HTMLInputElement | null) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // clipboard API unavailable (http origin, denied permission): select the field and use the legacy command
    if (!fallback) return false;
    fallback.focus();
    fallback.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}

export function RecoveryCard({
  handle,
  cartId,
  recoveryUrl,
  email,
  status,
  sentLabel,
  canSend,
  blockedReason,
}: {
  handle: string;
  cartId: string;
  recoveryUrl: string | null;
  email: string | null;
  status: RecoveryStatus;
  /** "September 13, 2026 at 3:04 pm" when an email went out. */
  sentLabel: string | null;
  canSend: boolean;
  blockedReason: string | null;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [sending, start] = useTransition();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!recoveryUrl) return;
    if (await copyText(recoveryUrl, inputRef.current)) {
      setCopied(true);
      toast.success("Recovery link copied");
      window.setTimeout(() => setCopied(false), 2000);
    } else toast.error("Couldn't copy the link. Select it and copy it manually.");
  };

  const send = () =>
    start(async () => {
      const res = await sendRecoveryEmailAction(handle, cartId);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Recovery email sent");
      router.refresh();
    });

  const sent = status.label === "Sent" || status.label === "Recovered";

  return (
    <Card title="Cart recovery" actions={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}>
      <div className="space-y-4">
        <p className="text-[13px] text-[var(--p-text-subdued)]">
          {sentLabel ? (
            <>
              A recovery email was sent to <span className="text-[var(--p-text)]">{email}</span> on {sentLabel}.
            </>
          ) : email ? (
            <>
              Send <span className="text-[var(--p-text)]">{email}</span> an email with a link back to their cart, or share the link yourself.
            </>
          ) : (
            "There's no email address on this checkout. You can still share the recovery link with the shopper."
          )}
        </p>

        <div className="space-y-1.5">
          <label htmlFor="recovery-link" className="text-[13px]">
            Recovery link
          </label>
          {recoveryUrl ? (
            <div className="flex gap-2">
              <Input id="recovery-link" ref={inputRef} readOnly value={recoveryUrl} onFocus={(e) => e.currentTarget.select()} className="h-8 font-mono text-xs" />
              <Button type="button" variant="outline" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-[var(--p-text-subdued)]">This checkout has no recovery link.</p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--p-border)] pt-3">
          {blockedReason && <p className="mr-auto text-xs text-[var(--p-text-subdued)]">{blockedReason}</p>}
          <Button type="button" onClick={send} disabled={!canSend || sending}>
            <Mail />
            {sending ? "Sending…" : sent ? "Resend recovery email" : "Send recovery email"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
