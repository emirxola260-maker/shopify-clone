"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { SecretPanel } from "../webhooks-manager";
import { deleteWebhookAction, rotateWebhookSecretAction, sendTestWebhookAction, updateWebhookAction } from "../actions";

/** One endpoint's own settings: its URL, its switch, a new secret, or no endpoint at all. */
export function EndpointSettings({
  handle,
  id,
  wire,
  initialUri,
  initialEnabled,
  secretLast4,
  disabledReason,
  canWrite,
}: {
  handle: string;
  id: string;
  wire: string;
  initialUri: string;
  initialEnabled: boolean;
  secretLast4: string;
  disabledReason: string | null;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [uri, setUri] = useState(initialUri);
  const [enabled, setEnabled] = useState(initialEnabled);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<null | "rotate" | "delete">(null);
  const [busy, start] = useTransition();
  const dirty = uri !== initialUri || enabled !== initialEnabled;

  const run = (fn: () => Promise<void>) => start(async () => void (await fn()));

  const save = () =>
    run(async () => {
      const res = await updateWebhookAction(handle, id, { uri, enabled });
      if (!res.ok) return setError(res.fieldErrors?.uri?.[0] ?? res.error);
      setError(null);
      toast.success("Endpoint saved");
      router.refresh();
    });

  const rotate = () =>
    run(async () => {
      const res = await rotateWebhookSecretAction(handle, id);
      setConfirming(null);
      if (!res.ok) return void toast.error(res.error);
      setSecret(res.data.secret);
      router.refresh();
    });

  const remove = () =>
    run(async () => {
      const res = await deleteWebhookAction(handle, id);
      setConfirming(null);
      if (!res.ok) return void toast.error(res.error);
      router.push(`/store/${handle}/settings/webhooks`);
    });

  const sendTest = () =>
    run(async () => {
      const res = await sendTestWebhookAction(handle, id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Test sent");
      router.refresh();
    });

  return (
    <>
      {secret && <SecretPanel secret={secret} onDone={() => setSecret(null)} />}
      <Card title="Endpoint">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="info">{wire}</StatusBadge>
            {enabled ? <StatusBadge tone="success">On</StatusBadge> : <StatusBadge tone="critical">Off</StatusBadge>}
            <span className="text-xs text-[var(--p-text-subdued)]">Signing secret ends in {secretLast4}</span>
          </div>
          {disabledReason && <p className="text-xs text-[var(--p-critical)]">{disabledReason}</p>}
          <Field label="URL" htmlFor="endpoint-uri" error={error}>
            <Input id="endpoint-uri" value={uri} maxLength={2048} disabled={!canWrite || busy} onChange={(e) => setUri(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <Switch checked={enabled} disabled={!canWrite || busy} onCheckedChange={setEnabled} aria-label="Send events to this endpoint" />
            Send events to this endpoint
          </label>
          {canWrite && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy || !dirty} onClick={save}>
                {busy ? "Saving…" : "Save"}
              </Button>
              <Button variant="outline" size="sm" disabled={busy || !enabled} onClick={sendTest}>
                Send test
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming("rotate")}>
                Rotate secret
              </Button>
              <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setConfirming("delete")}>
                Delete
              </Button>
            </div>
          )}
        </div>
      </Card>

      <AlertDialog open={confirming !== null} onOpenChange={(o) => !o && !busy && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming === "rotate" ? "Rotate the signing secret?" : "Delete this endpoint?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirming === "rotate"
                ? "The new secret takes effect immediately — deliveries signed with the old one stop verifying as soon as you confirm."
                : `Stop sending ${wire} to ${initialUri}? Its delivery log goes with it.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirming === "delete" ? "destructive" : "default"}
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                if (confirming === "rotate") rotate();
                else remove();
              }}
            >
              {confirming === "rotate" ? "Rotate" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
