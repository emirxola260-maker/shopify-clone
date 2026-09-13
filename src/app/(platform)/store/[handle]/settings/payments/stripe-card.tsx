"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { Copy, CreditCard, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/admin/page";
import { StatusBadge } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveStripeSettingsAction } from "./actions";

export type StripeSettings = { enabled: boolean; captureMethod: "AUTOMATIC" | "MANUAL" };

const CARD_TITLE = "Credit card payments (Stripe)";
const WEBHOOK_PATH = "/api/stripe/webhook";

const ENV_VARS = [
  { name: "STRIPE_SECRET_KEY", help: "Your secret API key. A key that starts with sk_test_ keeps card payments in test mode." },
  { name: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", help: "Your publishable key (pk_…), used by the card form at checkout." },
  { name: "STRIPE_WEBHOOK_SECRET", help: "The signing secret (whsec_…) of the webhook endpoint below, so payment updates reach your orders." },
] as const;

const CAPTURE_OPTIONS = [
  { value: "AUTOMATIC", label: "Automatically at checkout", help: "The card is charged as soon as the customer places the order." },
  { value: "MANUAL", label: "Manually", help: "The card is only authorized at checkout. Capture the payment from the order page before the authorization expires (usually after 7 days)." },
] as const;

export function StripeCard(props: { handle: string; configured: boolean; testMode: boolean; webhookConfigured: boolean; initial: StripeSettings }) {
  if (!props.configured) return <StripeSetupCard handle={props.handle} initial={props.initial} />;
  return <StripeSettingsForm handle={props.handle} testMode={props.testMode} webhookConfigured={props.webhookConfigured} initial={props.initial} />;
}

/** Keys are missing: explain how to connect Stripe instead of showing controls that can't work. */
function StripeSetupCard({ handle, initial }: { handle: string; initial: StripeSettings }) {
  const router = useRouter();
  const [saving, start] = useTransition();
  // card payments were turned on while keys were present; allow switching them off without keys
  const turnOff = () =>
    start(async () => {
      const res = await saveStripeSettingsAction(handle, { enabled: false, captureMethod: initial.captureMethod });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Card payments turned off");
      router.refresh();
    });
  return (
    <Card title={CARD_TITLE} actions={<StatusBadge>Not set up</StatusBadge>}>
      <div className="space-y-4 text-[13px]">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--p-surface-secondary)]">
            <CreditCard className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
          </span>
          <p className="text-[var(--p-text-subdued)]">
            Let customers pay by credit or debit card at checkout. Card payments are processed by your Stripe account, which you connect by adding its API keys to the server environment.
          </p>
        </div>

        <ol className="space-y-4">
          <SetupStep n={1} title="Add your Stripe keys to the environment">
            <ul className="mt-2 divide-y divide-[var(--p-border)] rounded-lg border border-[var(--p-border)]">
              {ENV_VARS.map((v) => (
                <li key={v.name} className="px-3 py-2">
                  <code className="font-mono text-xs font-semibold">{v.name}</code>
                  <p className="mt-0.5 text-xs text-[var(--p-text-subdued)]">{v.help}</p>
                </li>
              ))}
            </ul>
          </SetupStep>
          <SetupStep n={2} title="Create a webhook endpoint in Stripe">
            <p className="mt-1 text-[var(--p-text-subdued)]">
              In the Stripe Dashboard, add an endpoint that points to <code className="font-mono text-xs">{WEBHOOK_PATH}</code> on this domain, then copy its signing secret into{" "}
              <code className="font-mono text-xs">STRIPE_WEBHOOK_SECRET</code>.
            </p>
            <WebhookUrl />
          </SetupStep>
          <SetupStep n={3} title="Restart the server">
            <p className="mt-1 text-[var(--p-text-subdued)]">Once the keys are loaded, you can turn on card payments and choose how payments are captured here.</p>
          </SetupStep>
        </ol>

        {initial.enabled && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--p-warning-bg)] px-3 py-2 text-xs text-[#4f4700]">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1">Card payments are turned on for this store, but they stay hidden at checkout until the keys are added.</p>
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={turnOff}>
              {saving ? "Turning off…" : "Turn off card payments"}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function SetupStep({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-[var(--p-border-strong)] text-xs font-semibold" aria-hidden>
        {n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </li>
  );
}

const noopSubscribe = () => () => {};

/** Full webhook URL on the client; the server render shows the path only, so hydration matches. */
function WebhookUrl() {
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${WEBHOOK_PATH}`);
      toast.success("Webhook URL copied");
    } catch {
      toast.error("Couldn't copy the URL. Select it and copy it manually.");
    }
  };
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg border border-[var(--p-border)] bg-[var(--p-surface-secondary)] py-1.5 pr-1.5 pl-3">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">
        {origin}
        {WEBHOOK_PATH}
      </code>
      <Button type="button" variant="outline" size="sm" aria-label="Copy webhook URL" onClick={copy}>
        <Copy aria-hidden /> Copy
      </Button>
    </div>
  );
}

/** Keys are present: turn card payments on/off and pick a capture method (contextual save bar). */
function StripeSettingsForm({ handle, testMode, webhookConfigured, initial }: { handle: string; testMode: boolean; webhookConfigured: boolean; initial: StripeSettings }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [baseline, setBaseline] = useState(JSON.stringify(initial));
  const [saving, start] = useTransition();
  const uid = useId();
  const switchId = `${uid}-enabled`;
  const dirty = JSON.stringify(form) !== baseline;

  const save = () =>
    start(async () => {
      const res = await saveStripeSettingsAction(handle, form);
      if (!res.ok) return void toast.error(res.error);
      setBaseline(JSON.stringify(form));
      toast.success(form.enabled ? "Card payment settings saved" : "Card payments turned off");
      router.refresh();
    });

  return (
    <>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setForm(JSON.parse(baseline))} />
      <Card title={CARD_TITLE} actions={testMode ? <StatusBadge tone="warning">Test mode</StatusBadge> : <StatusBadge tone="success">Live</StatusBadge>}>
        <div className="space-y-4 text-[13px]">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor={switchId} className="text-[13px] font-medium">
                Accept credit card payments
              </Label>
              <p className="mt-1 text-xs text-[var(--p-text-subdued)]">Customers can pay by card at checkout. Payments are processed by Stripe.</p>
            </div>
            <Switch id={switchId} checked={form.enabled} onCheckedChange={(c) => setForm((f) => ({ ...f, enabled: c }))} />
          </div>

          <fieldset className="space-y-2 border-t border-[var(--p-border)] pt-4">
            <legend className="sr-only">Payment capture method</legend>
            <p aria-hidden className="font-medium">
              Payment capture method
            </p>
            {CAPTURE_OPTIONS.map((o) => (
              <label key={o.value} className="flex items-start gap-2">
                <input
                  type="radio"
                  name={`${uid}-capture`}
                  value={o.value}
                  checked={form.captureMethod === o.value}
                  onChange={() => setForm((f) => ({ ...f, captureMethod: o.value }))}
                  className="mt-0.5 accent-[var(--p-primary)]"
                />
                <span>
                  <span className="font-medium">{o.label}</span>
                  <span className="block text-xs text-[var(--p-text-subdued)]">{o.help}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {testMode && (
            <p className="rounded-lg bg-[var(--p-info-bg)] px-3 py-2 text-xs text-[#00527c]">
              Test mode is on because the secret key starts with sk_test_. No real charges are made; use Stripe test cards such as 4242 4242 4242 4242.
            </p>
          )}
          {!webhookConfigured && (
            <p className="flex items-start gap-2 rounded-lg bg-[var(--p-warning-bg)] px-3 py-2 text-xs text-[#4f4700]">
              <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
              <span>
                STRIPE_WEBHOOK_SECRET isn&apos;t set. Point a Stripe webhook endpoint at <code className="font-mono">{WEBHOOK_PATH}</code> and add its signing secret so orders update when payments succeed.
              </span>
            </p>
          )}
        </div>
      </Card>
    </>
  );
}
