"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Copy, Webhook } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card, EmptyState } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { TOPIC_GROUPS, TOPICS } from "@/server/modules/webhooks/topics";
import { createWebhookAction, deleteWebhookAction, sendTestWebhookAction, setWebhookEnabledAction } from "./actions";
import { DELIVERY_LABELS, DELIVERY_TONES, deliveryLabel, type DeliveryRow } from "./delivery-status";

export type EndpointRow = {
  id: string;
  topic: string;
  wire: string;
  label: string;
  uri: string;
  enabled: boolean;
  disabledReason: string | null;
  secretLast4: string;
  lastStatus: DeliveryRow["status"] | null;
  lastDeliveryAt: string | null;
};

/** Settings › Webhooks: where a merchant points Shopcraft's events at their own server. */
export function WebhooksManager({
  handle,
  endpoints,
  deliveries,
  canWrite,
}: {
  handle: string;
  endpoints: EndpointRow[];
  deliveries: (DeliveryRow & { endpointId: string; endpointUri: string })[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [topic, setTopic] = useState(TOPICS.find((t) => t.emitted)!.topic);
  const [uri, setUri] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [removing, setRemoving] = useState<EndpointRow | null>(null);
  const [busy, start] = useTransition();
  const base = `/store/${handle}/settings/webhooks`;

  const run = (fn: () => Promise<void>) => start(async () => void (await fn()));

  const add = () =>
    run(async () => {
      const res = await createWebhookAction(handle, { topic, uri, enabled: true });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        setFormError(res.fieldErrors ? null : res.error);
        return;
      }
      setAdding(false);
      setUri("");
      setErrors({});
      setFormError(null);
      setSecret(res.data.secret);
      router.refresh();
    });

  const sendTest = (endpoint: EndpointRow) =>
    run(async () => {
      const res = await sendTestWebhookAction(handle, endpoint.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Test sent. The delivery shows up below in a moment.");
      router.refresh();
    });

  const toggle = (endpoint: EndpointRow) =>
    run(async () => {
      const res = await setWebhookEnabledAction(handle, endpoint.id, !endpoint.enabled);
      if (!res.ok) return void toast.error(res.error);
      toast.success(endpoint.enabled ? "Endpoint turned off" : "Endpoint turned on");
      router.refresh();
    });

  const remove = () =>
    run(async () => {
      if (!removing) return;
      const res = await deleteWebhookAction(handle, removing.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Stopped sending to ${res.data.uri}`);
      setRemoving(null);
      router.refresh();
    });

  const addButton = (
    <Button onClick={() => setAdding(true)} disabled={busy}>
      Add endpoint
    </Button>
  );

  return (
    <AdminPage title="Webhooks" subtitle="Send events to your own server when something happens in this store." actions={canWrite && endpoints.length > 0 ? addButton : undefined}>
      <div className="space-y-4">
        {secret && <SecretPanel secret={secret} onDone={() => setSecret(null)} isNew />}

        {endpoints.length === 0 ? (
          <Card padded={false}>
            <EmptyState
              heading="No endpoints yet"
              image={
                <span className="grid size-12 place-items-center rounded-full bg-[var(--p-surface-secondary)]">
                  <Webhook className="size-6 text-[var(--p-text-subdued)]" />
                </span>
              }
              action={canWrite ? addButton : undefined}
            >
              Add one to receive orders, products and customers as JSON, signed so your server can tell the request really came from Shopcraft.
            </EmptyState>
          </Card>
        ) : (
          <Card title="Endpoints" padded={false}>
            <ul className="divide-y divide-[var(--p-border)] border-t border-[var(--p-border)]">
              {endpoints.map((endpoint) => (
                <li key={endpoint.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone="info">{endpoint.wire}</StatusBadge>
                    <Link href={`${base}/${endpoint.id}`} className="min-w-0 truncate text-[13px] font-medium text-[var(--p-link)] hover:underline">
                      {endpoint.uri}
                    </Link>
                    {endpoint.enabled ? <StatusBadge tone="success">On</StatusBadge> : <StatusBadge tone="critical">Off</StatusBadge>}
                    {endpoint.lastStatus && <StatusBadge tone={DELIVERY_TONES[endpoint.lastStatus]}>Last: {DELIVERY_LABELS[endpoint.lastStatus]}</StatusBadge>}
                    {canWrite && (
                      <span className="ml-auto flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" disabled={busy || !endpoint.enabled} onClick={() => sendTest(endpoint)}>
                          Send test
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => toggle(endpoint)}>
                          {endpoint.enabled ? "Turn off" : "Turn on"}
                        </Button>
                        <Button variant="ghost" size="sm" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setRemoving(endpoint)}>
                          Delete
                        </Button>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--p-text-subdued)]">
                    {endpoint.label} · signing secret ends in {endpoint.secretLast4}
                    {endpoint.lastDeliveryAt ? ` · last delivery ${endpoint.lastDeliveryAt}` : " · nothing sent yet"}
                  </p>
                  {endpoint.disabledReason && <p className="text-xs text-[var(--p-critical)]">{endpoint.disabledReason}</p>}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card title="Recent deliveries" padded={false}>
          {deliveries.length === 0 ? (
            <p className="px-4 pb-4 text-[13px] text-[var(--p-text-subdued)]">Nothing has been sent yet. {canWrite && endpoints.length > 0 ? "Use Send test above to try an endpoint." : ""}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]" aria-label="Recent deliveries">
                <thead className="text-left text-xs text-[var(--p-text-subdued)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Topic</th>
                    <th className="px-4 py-2 font-medium">Endpoint</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Attempts</th>
                    <th className="px-4 py-2 font-medium">HTTP</th>
                    <th className="px-4 py-2 font-medium">When</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id} className="border-t border-[var(--p-border)] align-top">
                      <td className="px-4 py-2 whitespace-nowrap">
                        {d.wire}
                        {d.test && <span className="ml-1 text-[var(--p-text-subdued)]">(test)</span>}
                      </td>
                      <td className="max-w-[18rem] truncate px-4 py-2">
                        <Link href={`${base}/${d.endpointId}`} className="text-[var(--p-link)] hover:underline">
                          {d.endpointUri}
                        </Link>
                      </td>
                      <td className="px-4 py-2">
                        <StatusBadge tone={DELIVERY_TONES[d.status]}>{deliveryLabel(d.status, d.attempts)}</StatusBadge>
                      </td>
                      <td className="px-4 py-2">{d.attempts}</td>
                      <td className="px-4 py-2">{d.lastResponseStatus ?? "—"}</td>
                      <td className="px-4 py-2 whitespace-nowrap text-[var(--p-text-subdued)]" title={d.createdAtLong}>
                        {d.createdAtShort}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={adding}
        onOpenChange={(o) => {
          if (o || busy) return;
          setAdding(false);
          setErrors({});
          setFormError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add endpoint</DialogTitle>
            <DialogDescription>Shopcraft POSTs the event as JSON and signs the body so your server can check it came from here.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Field label="Event" htmlFor="webhook-topic" error={errors.topic?.[0]}>
              <select
                id="webhook-topic"
                className="h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm"
                value={topic}
                disabled={busy}
                onChange={(e) => setTopic(e.target.value as typeof topic)}
              >
                {TOPIC_GROUPS.map((group) => {
                  const items = TOPICS.filter((t) => t.emitted && t.group === group.id);
                  if (!items.length) return null;
                  return (
                    <optgroup key={group.id} label={group.title}>
                      {items.map((t) => (
                        <option key={t.topic} value={t.topic}>
                          {t.wire} — {t.label}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </Field>
            <Field label="URL" htmlFor="webhook-uri" error={errors.uri?.[0]} help="An https address on the public internet.">
              <Input id="webhook-uri" value={uri} placeholder="https://example.com/webhooks/shopcraft" maxLength={2048} disabled={busy} onChange={(e) => setUri(e.target.value)} />
            </Field>
            {formError && <p className="text-xs text-[var(--p-critical)]">{formError}</p>}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setErrors({});
                setFormError(null);
              }}
            >
              Cancel
            </Button>
            <Button onClick={add} disabled={busy}>
              {busy ? "Adding…" : "Add endpoint"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && !busy && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this endpoint?</AlertDialogTitle>
            <AlertDialogDescription>
              Stop sending {removing?.wire} to {removing?.uri}? Its delivery log goes with it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}

/**
 * Shown once after a create or a rotate. The wording is careful not to promise more than it can.
 *
 * `isNew` is what tells the two apart: only a brand-new endpoint waits for the subscriptions cache,
 * so only a create says so. On a rotate the endpoint may be months old and is already receiving —
 * what matters there is that the old secret has stopped verifying.
 */
export function SecretPanel({ secret, onDone, isNew = false }: { secret: string; onDone: () => void; isNew?: boolean }) {
  return (
    <Card title="Signing secret">
      <div className="space-y-2">
        <p className="text-[13px] text-[var(--p-text-subdued)]">
          Copy this into your server. It&apos;s shown here now and then only as its last four characters — rotate it if you lose it.
        </p>
        {isNew && (
          <p className="text-[13px] text-[var(--p-text-subdued)]">
            Real events can take a few seconds to start reaching a brand-new endpoint. Send test doesn&apos;t wait for that, so use it to check your server now.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <code data-testid="webhook-secret" className="min-w-0 flex-1 truncate rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)] px-2 py-1.5 font-mono text-xs break-all">
            {secret}
          </code>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              navigator.clipboard?.writeText(secret).then(
                () => toast.success("Secret copied"),
                () => toast.error("Copy it by hand — the browser refused clipboard access"),
              );
            }}
          >
            <Copy className="size-3.5" aria-hidden /> Copy
          </Button>
          <Button variant="ghost" size="sm" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    </Card>
  );
}
