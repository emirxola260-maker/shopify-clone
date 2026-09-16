"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { Mail, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { INTRO_MAX, PLACEHOLDERS, SUBJECT_MAX, type PlaceholderName } from "@/server/modules/notifications/catalog";
import { previewNotificationAction, revertNotificationAction, saveNotificationAction, sendTestNotificationAction } from "../actions";

type Info = {
  kind: string;
  title: string;
  description: string;
  audience: "customer" | "staff";
  control: "toggle" | "always" | "checkout";
  alwaysReason: string | null;
  defaultSubject: string;
  placeholders: PlaceholderName[];
};

type Draft = { enabled: boolean; subject: string; intro: string };

/**
 * One notification's settings: whether it is sent, the subject line, a message of the store's own
 * above the built-in content, and a live preview of the real email with sample data. The preview
 * runs in a sandboxed iframe, so email HTML can never script the admin.
 */
export function NotificationEditor({ handle, slug, info, initial, canWrite }: { handle: string; slug: string; info: Info; initial: Draft; canWrite: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState<Draft>(initial);
  const [saved, setSaved] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [preview, setPreview] = useState<{ subject: string; html: string; to: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [sending, startSending] = useTransition();
  const [loadingPreview, startPreview] = useTransition();
  const subjectId = useId();
  const introId = useId();
  const subjectRef = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const customized = Boolean(saved.subject || saved.intro);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setForm((f) => ({ ...f, [key]: value }));

  const loadPreview = useCallback(
    (draft: Draft) =>
      startPreview(async () => {
        const res = await previewNotificationAction(handle, slug, { subject: draft.subject, intro: draft.intro });
        if (!res.ok) {
          setPreview(null);
          setPreviewError(res.error);
          return;
        }
        setPreviewError(null);
        setPreview(res.data);
      }),
    [handle, slug],
  );

  // the preview follows what is typed, a moment after typing stops
  useEffect(() => {
    const id = setTimeout(() => loadPreview(form), 400);
    return () => clearTimeout(id);
  }, [form, loadPreview]);

  const save = () =>
    startSaving(async () => {
      const res = await saveNotificationAction(handle, { kind: info.kind, enabled: form.enabled, subject: form.subject, intro: form.intro });
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      setSaved(form);
      toast.success("Notification saved");
      router.refresh();
    });

  const revert = () =>
    startSaving(async () => {
      const res = await revertNotificationAction(handle, slug);
      if (!res.ok) return void toast.error(res.error);
      const next = { enabled: true, subject: "", intro: "" };
      setForm(next);
      setSaved(next);
      setErrors({});
      toast.success(res.data.reverted ? "Reverted to the default email" : "This notification already uses the default email");
      router.refresh();
    });

  const sendTest = () =>
    startSending(async () => {
      const res = await sendTestNotificationAction(handle, slug, { subject: form.subject, intro: form.intro });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Test email sent to ${res.data.to}`);
    });

  const insert = (name: string) => {
    const el = subjectRef.current;
    const token = `{{${name}}}`;
    if (!el) return set("subject", `${form.subject}${token}`);
    const start = el.selectionStart ?? form.subject.length;
    const end = el.selectionEnd ?? start;
    const next = `${form.subject.slice(0, start)}${token}${form.subject.slice(end)}`.slice(0, SUBJECT_MAX);
    set("subject", next);
    requestAnimationFrame(() => {
      el.focus();
      const at = Math.min(start + token.length, next.length);
      el.setSelectionRange(at, at);
    });
  };

  const disabledReason =
    info.control === "checkout"
      ? "Turn these emails on or off in Settings › Checkout."
      : info.control === "always"
        ? (info.alwaysReason ?? "This email can't be turned off.")
        : null;

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={info.title}
        subtitle={info.description}
        backHref={`/store/${handle}/settings/notifications`}
        actions={
          canWrite ? (
            <>
              <Button type="button" variant="outline" disabled={sending} onClick={sendTest}>
                <Mail className="size-4" aria-hidden /> {sending ? "Sending…" : "Send test email"}
              </Button>
              {customized && (
                <Button type="button" variant="outline" disabled={saving} onClick={revert}>
                  Revert to default
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <Card title="Email">
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[13px] font-medium">Send this email</p>
                    <p className="text-xs text-[var(--p-text-subdued)]">
                      {disabledReason ?? (info.audience === "staff" ? "Goes to your staff order notification recipients." : "Goes to the customer.")}
                    </p>
                  </div>
                  {info.control === "toggle" ? (
                    <Switch checked={form.enabled} disabled={!canWrite || saving} aria-label="Send this email" onCheckedChange={(v) => set("enabled", v)} />
                  ) : (
                    <StatusBadge tone="success">Always on</StatusBadge>
                  )}
                </div>

                <Field label="Subject" htmlFor={subjectId} error={errors.subject?.[0] ?? null} help={`Leave empty to use the default: ${info.defaultSubject}`}>
                  <Input
                    id={subjectId}
                    ref={subjectRef}
                    value={form.subject}
                    maxLength={SUBJECT_MAX}
                    disabled={!canWrite || saving}
                    placeholder={info.defaultSubject}
                    aria-invalid={errors.subject ? true : undefined}
                    onChange={(e) => set("subject", e.target.value)}
                  />
                </Field>

                {info.placeholders.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-xs text-[var(--p-text-subdued)]">Add to the subject:</p>
                    <ul className="flex flex-wrap gap-1.5">
                      {info.placeholders.map((name) => (
                        <li key={name}>
                          <button
                            type="button"
                            disabled={!canWrite || saving}
                            title={PLACEHOLDERS[name]}
                            onClick={() => insert(name)}
                            className="rounded-md border border-[var(--p-border-strong)] bg-[var(--p-surface)] px-2 py-1 font-mono text-xs hover:bg-[var(--p-surface-hover)] disabled:opacity-50"
                          >
                            {`{{${name}}}`}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <Field
                  label="Message"
                  htmlFor={introId}
                  error={errors.intro?.[0] ?? null}
                  help="Shown above the built-in content of the email. Leave empty for none."
                >
                  <Textarea
                    id={introId}
                    rows={4}
                    value={form.intro}
                    maxLength={INTRO_MAX}
                    disabled={!canWrite || saving}
                    aria-invalid={errors.intro ? true : undefined}
                    onChange={(e) => set("intro", e.target.value)}
                  />
                </Field>
              </div>
            </Card>

            <Card title="Staff recipients">
              <p className="text-[13px] text-[var(--p-text-subdued)]">
                {info.audience === "staff" ? (
                  <>
                    Choose who receives this email in{" "}
                    <Link href={`/store/${handle}/settings/checkout`} className="text-[var(--p-link)] hover:underline">
                      Settings › Checkout
                    </Link>
                    .
                  </>
                ) : (
                  <>This email goes to the customer it is about. Test emails go to your own address.</>
                )}
              </p>
            </Card>
          </div>

          <Card
            title="Preview"
            className="min-w-0 self-start"
            actions={
              <Button type="button" variant="ghost" size="sm" disabled={loadingPreview} onClick={() => loadPreview(form)}>
                <RefreshCw className={loadingPreview ? "size-4 animate-spin" : "size-4"} aria-hidden /> Refresh
              </Button>
            }
          >
            {previewError ? (
              <p className="text-[13px] text-[var(--p-critical)]">{previewError}</p>
            ) : preview ? (
              <div className="space-y-2">
                <p className="text-[13px]">
                  <span className="text-[var(--p-text-subdued)]">Subject: </span>
                  {preview.subject}
                </p>
                <p className="text-xs text-[var(--p-text-subdued)]">To {preview.to} · sample data</p>
                <iframe title={`${info.title} preview`} sandbox="" srcDoc={preview.html} className="h-[560px] w-full rounded-lg border border-[var(--p-border)] bg-white" />
              </div>
            ) : (
              <p className="text-[13px] text-[var(--p-text-subdued)]">Loading the preview…</p>
            )}
          </Card>
        </div>
      </AdminPage>
    </>
  );
}
