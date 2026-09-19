"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { Mail, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { EmailPreview, type EmailPreviewData } from "@/components/admin/email-preview";
import { Field } from "@/components/admin/fields";
import { SaveBar } from "@/components/admin/save-bar";
import { RichTextEditor } from "@/components/admin/rich-text-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PLACEHOLDERS } from "@/server/modules/notifications/catalog";
import { CAMPAIGN_PLACEHOLDERS, CAMPAIGN_PREHEADER_MAX, CAMPAIGN_SUBJECT_MAX, CAMPAIGN_TITLE_MAX, SCHEDULE_MAX_DAYS } from "@/lib/marketing/campaign";
import { isoToZonedInput, zonedInputToIso } from "@/lib/dates";
import { ResourcePicker, type PickerItem, type PickerResource, type PickerSearch } from "../../../discounts/resource-picker";
import {
  audienceCountAction,
  createCampaignAction,
  deleteCampaignAction,
  previewCampaignAction,
  scheduleCampaignAction,
  searchCollectionsForCampaignAction,
  searchProductsForCampaignAction,
  sendCampaignNowAction,
  sendTestCampaignAction,
  unscheduleCampaignAction,
  updateCampaignAction,
} from "../actions";
import type { SegmentChoice } from "../queries";

const SELECT_CLASS = "h-8 w-full rounded-lg border border-input bg-white px-2 text-[13px]";

export type CampaignDraftForm = {
  title: string;
  subject: string;
  preheader: string;
  bodyHtml: string;
  audience: "ALL_SUBSCRIBED" | "SEGMENT";
  segmentId: string | null;
  block: "NONE" | "PRODUCT" | "COLLECTION";
  productId: string | null;
  collectionId: string | null;
};

/**
 * Writing one campaign.
 *
 * The body is the same RichTextEditor as Pages and Blog posts, sanitized server-side by the same
 * `sanitizeRichText` — a campaign is not a new place where merchant HTML is trusted. The preview
 * beside it is the real template rendered by the server with sample data and shown in a sandboxed
 * iframe, which is what makes that safe to look at.
 *
 * The featured block reuses the discounts ResourcePicker in its single-select mode, with this
 * screen's own `search` (the picker's default actions are gated on discounts:write and
 * products:read, which a campaigns member has no reason to hold).
 *
 * Send now and Schedule refuse a dirty form rather than silently sending what was last saved.
 */
export function CampaignEditor({
  handle,
  campaignId,
  initial,
  initialBlockItem,
  segments,
  canWrite,
  storeLocked,
  repricingMarket,
  timeZone,
  status,
  scheduledLabel,
  scheduledAtIso,
}: {
  handle: string;
  campaignId: string | null;
  initial: CampaignDraftForm;
  initialBlockItem: PickerItem | null;
  segments: SegmentChoice[];
  canWrite: boolean;
  storeLocked: boolean;
  /** the store has a live market that prices differently, so the block's price depends on who is reading */
  repricingMarket: boolean;
  timeZone: string;
  status: "DRAFT" | "SCHEDULED";
  /** when a scheduled campaign goes out, in the store's zone */
  scheduledLabel: string | null;
  /** the same instant, for the Schedule dialog to reopen on */
  scheduledAtIso: string | null;
}) {
  const router = useRouter();
  const [id, setId] = useState(campaignId);
  const [form, setForm] = useState<CampaignDraftForm>(initial);
  const [saved, setSaved] = useState<CampaignDraftForm>(initial);
  const [blockItem, setBlockItem] = useState<PickerItem | null>(initialBlockItem);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [preview, setPreview] = useState<EmailPreviewData | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [audience, setAudience] = useState<{ reach: number | null; subscribed: number } | null>(null);
  const [picker, setPicker] = useState<PickerResource | null>(null);
  const [confirmSend, setConfirmSend] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(() => isoToZonedInput(scheduledAtIso, timeZone));
  const [saving, startSaving] = useTransition();
  const [sending, startSending] = useTransition();
  const [loadingPreview, startPreview] = useTransition();
  const subjectRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const subjectId = useId();
  const preheaderId = useId();
  const audienceId = useId();
  const segmentId = useId();

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = <K extends keyof CampaignDraftForm>(key: K, value: CampaignDraftForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const payload = () => ({ ...form, preheader: form.preheader || null });

  // the preview follows what is typed, a moment after typing stops — the notification editor's rhythm
  const loadPreview = useCallback(
    (draft: CampaignDraftForm) =>
      startPreview(async () => {
        const res = await previewCampaignAction(handle, campaignId, { ...draft, preheader: draft.preheader || null });
        if (!res.ok) {
          setPreview(null);
          setPreviewError(res.error);
          return;
        }
        setPreviewError(null);
        setPreview(res.data);
      }),
    [handle, campaignId],
  );
  useEffect(() => {
    const t = setTimeout(() => loadPreview(form), 500);
    return () => clearTimeout(t);
  }, [form, loadPreview]);

  // and so does the recipient count
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const res = await audienceCountAction(handle, form.audience, form.segmentId);
      if (!cancelled) setAudience(res.ok ? res.data : null);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [handle, form.audience, form.segmentId]);

  const search: PickerSearch = useCallback((h, resource, q) => (resource === "collections" ? searchCollectionsForCampaignAction(h, q) : searchProductsForCampaignAction(h, q)), []);

  const save = () =>
    startSaving(async () => {
      const res = id ? await updateCampaignAction(handle, id, payload()) : await createCampaignAction(handle, payload());
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setErrors({});
      setSaved(form);
      toast.success(id ? "Campaign saved" : "Campaign created");
      if (!id) {
        setId(res.data.id);
        router.replace(`/store/${handle}/marketing/campaigns/${res.data.id}`);
        return;
      }
      router.refresh();
    });

  const sendTest = () =>
    startSending(async () => {
      if (!id) return void toast.error("Save the campaign before sending a test of it.");
      const res = await sendTestCampaignAction(handle, id, payload());
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Test email sent to ${res.data.to}`);
    });

  const sendNow = () =>
    startSending(async () => {
      if (!id) return;
      const res = await sendCampaignNowAction(handle, id);
      setConfirmSend(false);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      toast.success(`Sending to ${res.data.audienceSize} customer${res.data.audienceSize === 1 ? "" : "s"}`);
      router.refresh();
    });

  // "09:00" under a field that says "times are in the store's zone" is 09:00 *there*, whoever typed
  // it: new Date("2026-03-10T09:00") would read it in this browser's zone instead and schedule the
  // campaign hours off for any merchant not sitting in the store's. The discounts form makes the
  // opposite promise ("times are in your time zone") and is right to parse it the other way.
  const scheduledIso = scheduleAt ? zonedInputToIso(scheduleAt, timeZone) : null;

  const schedule = () =>
    startSending(async () => {
      if (!id) return;
      const res = await scheduleCampaignAction(handle, id, scheduledIso ?? "");
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return void toast.error(res.error);
      }
      setScheduling(false);
      toast.success("Campaign scheduled");
      router.refresh();
    });

  // off the calendar and back to a draft — not cancelCampaignAction, which is terminal and would
  // leave a campaign the merchant only wanted to move impossible to send at all
  const unschedule = () =>
    startSending(async () => {
      if (!id) return;
      const res = await unscheduleCampaignAction(handle, id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Schedule cancelled. It's a draft again.");
      router.refresh();
    });

  const remove = () =>
    startSaving(async () => {
      if (!id) return;
      const res = await deleteCampaignAction(handle, id);
      setConfirmDelete(false);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Deleted “${res.data.title}”`);
      router.push(`/store/${handle}/marketing/campaigns`);
    });

  const insert = (name: string) => {
    const el = subjectRef.current;
    const token = `{{${name}}}`;
    if (!el) return set("subject", `${form.subject}${token}`);
    const start = el.selectionStart ?? form.subject.length;
    const end = el.selectionEnd ?? start;
    const next = `${form.subject.slice(0, start)}${token}${form.subject.slice(end)}`.slice(0, CAMPAIGN_SUBJECT_MAX);
    set("subject", next);
    requestAnimationFrame(() => {
      el.focus();
      const at = Math.min(start + token.length, next.length);
      el.setSelectionRange(at, at);
    });
  };

  const chooseBlock = (block: CampaignDraftForm["block"]) => {
    setBlockItem(null);
    setForm((f) => ({ ...f, block, productId: null, collectionId: null }));
    if (block !== "NONE") setPicker(block === "PRODUCT" ? "products" : "collections");
  };

  const busy = saving || sending;
  const blocked = !id || dirty;
  const blockedReason = !id ? "Save the campaign first" : dirty ? "Save or discard your changes first" : undefined;

  return (
    <>
      <SaveBar dirty={canWrite && dirty} saving={saving} onSave={save} onDiscard={() => setForm(saved)} />
      <AdminPage
        title={id ? saved.title || "Campaign" : "New campaign"}
        subtitle="Goes to your subscribed customers and to nobody else."
        backHref={`/store/${handle}/marketing/campaigns`}
        actions={
          canWrite ? (
            <>
              <Button type="button" variant="outline" disabled={busy || !id} title={!id ? "Save the campaign first" : undefined} onClick={sendTest}>
                <Mail className="size-4" aria-hidden /> {sending ? "Sending…" : "Send test"}
              </Button>
              {status === "SCHEDULED" && (
                <Button type="button" variant="outline" disabled={busy} onClick={unschedule} title="Take it off the schedule and keep it as a draft">
                  Cancel schedule
                </Button>
              )}
              <Button type="button" variant="outline" disabled={busy || blocked} title={blockedReason} onClick={() => setScheduling(true)}>
                Schedule
              </Button>
              <Button type="button" disabled={busy || blocked} title={blockedReason} onClick={() => setConfirmSend(true)}>
                Send now
              </Button>
            </>
          ) : undefined
        }
      >
        {status === "SCHEDULED" && scheduledLabel && (
          <p className="mb-3 rounded-lg bg-[var(--p-info-bg)] px-3 py-2 text-[13px] text-[#00527c]" data-campaign-scheduled="">
            Scheduled to send {scheduledLabel} ({timeZone}). It can still be edited, moved or taken off the schedule until then.
          </p>
        )}
        {form.audience === "SEGMENT" && !segments.length && (
          <p className="mb-3 text-[13px] text-[var(--p-critical)]">The segment this campaign was written for has been deleted. Choose another audience.</p>
        )}
        {storeLocked && (
          <p className="mb-3 rounded-lg bg-[var(--p-warning-bg)] px-3 py-2 text-[13px] text-[#4f4700]">
            Your storefront is behind its password page. Links in this campaign will land on the password screen until you open the store — which is fine for a test, and worth knowing before a real send.
          </p>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <Card title="Email">
              <div className="space-y-4">
                <Field label="Campaign name" htmlFor={titleId} error={errors.title?.[0] ?? null} help="Only you see this. It's how the campaign is listed.">
                  <Input id={titleId} value={form.title} maxLength={CAMPAIGN_TITLE_MAX} disabled={!canWrite || busy} onChange={(e) => set("title", e.target.value)} aria-invalid={errors.title ? true : undefined} />
                </Field>

                <Field label="Subject" htmlFor={subjectId} error={errors.subject?.[0] ?? null}>
                  <Input
                    id={subjectId}
                    ref={subjectRef}
                    value={form.subject}
                    maxLength={CAMPAIGN_SUBJECT_MAX}
                    disabled={!canWrite || busy}
                    onChange={(e) => set("subject", e.target.value)}
                    aria-invalid={errors.subject ? true : undefined}
                  />
                </Field>

                <div>
                  <p className="mb-1.5 text-xs text-[var(--p-text-subdued)]">Add to the subject:</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {CAMPAIGN_PLACEHOLDERS.map((name) => (
                      <li key={name}>
                        <button
                          type="button"
                          disabled={!canWrite || busy}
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

                <Field label="Preview text" htmlFor={preheaderId} error={errors.preheader?.[0] ?? null} help="The line some email clients show after the subject. Leave empty to repeat the subject.">
                  <Input
                    id={preheaderId}
                    value={form.preheader}
                    maxLength={CAMPAIGN_PREHEADER_MAX}
                    disabled={!canWrite || busy}
                    onChange={(e) => set("preheader", e.target.value)}
                    aria-invalid={errors.preheader ? true : undefined}
                  />
                </Field>

                <Field label="Body" error={errors.bodyHtml?.[0] ?? null}>
                  <RichTextEditor value={form.bodyHtml} onChange={(html) => set("bodyHtml", html)} ariaLabel="Campaign body" minHeight={220} />
                </Field>
              </div>
            </Card>

            <Card title="Featured">
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {(["NONE", "PRODUCT", "COLLECTION"] as const).map((value) => (
                    <label key={value} className="inline-flex items-center gap-1.5 text-[13px]">
                      <input type="radio" name="campaign-block" className="size-4 accent-[var(--p-primary)]" disabled={!canWrite || busy} checked={form.block === value} onChange={() => chooseBlock(value)} />
                      {value === "NONE" ? "Nothing" : value === "PRODUCT" ? "A product" : "A collection"}
                    </label>
                  ))}
                </div>
                {form.block !== "NONE" && (
                  <div className="flex items-center gap-3 rounded-lg border border-[var(--p-border)] px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-[13px]" data-campaign-block-title="">
                      {blockItem?.title ?? (form.block === "PRODUCT" ? "No product chosen" : "No collection chosen")}
                      {blockItem?.subtitle && <span className="ml-2 text-xs text-[var(--p-text-subdued)]">{blockItem.subtitle}</span>}
                    </span>
                    <Button type="button" size="sm" variant="outline" disabled={!canWrite || busy} onClick={() => setPicker(form.block === "PRODUCT" ? "products" : "collections")}>
                      {blockItem ? "Change" : "Choose"}
                    </Button>
                  </div>
                )}
                {form.block !== "NONE" && repricingMarket && (
                  <p className="text-xs text-[var(--p-text-subdued)]">
                    Each subscriber is quoted the price for the market their saved address is in. A subscriber with no address on file sees your base prices, and every email prints your store
                    currency — a market that only changes the currency shown changes nothing here. The page they land on is priced for wherever they are browsing from, which need not be the
                    address on file.
                  </p>
                )}
                {(errors.productId?.[0] || errors.collectionId?.[0] || errors.block?.[0]) && (
                  <p className="text-xs text-[var(--p-critical)]">{errors.productId?.[0] ?? errors.collectionId?.[0] ?? errors.block?.[0]}</p>
                )}
              </div>
            </Card>

            <Card title="Audience">
              <div className="space-y-3">
                <Field label="Send to" htmlFor={audienceId} error={errors.audience?.[0] ?? null}>
                  <select
                    id={audienceId}
                    className={SELECT_CLASS}
                    value={form.audience}
                    disabled={!canWrite || busy}
                    onChange={(e) => setForm((f) => ({ ...f, audience: e.target.value as CampaignDraftForm["audience"], segmentId: e.target.value === "SEGMENT" ? (f.segmentId ?? segments[0]?.id ?? null) : null }))}
                  >
                    <option value="ALL_SUBSCRIBED">All subscribed customers</option>
                    <option value="SEGMENT" disabled={!segments.length}>
                      A customer segment
                    </option>
                  </select>
                </Field>
                {form.audience === "SEGMENT" && (
                  <Field label="Segment" htmlFor={segmentId} error={errors.segmentId?.[0] ?? null}>
                    <select id={segmentId} className={SELECT_CLASS} value={form.segmentId ?? ""} disabled={!canWrite || busy} onChange={(e) => set("segmentId", e.target.value || null)}>
                      <option value="">Choose a segment</option>
                      {segments.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <p className="text-[13px] text-[var(--p-text-subdued)]" data-campaign-reach="">
                  {audience == null
                    ? "Counting…"
                    : audience.reach == null
                      ? "This audience can't be counted right now — check the segment's query."
                      : `${audience.reach.toLocaleString("en-US")} of ${audience.subscribed.toLocaleString("en-US")} subscribed customer${audience.subscribed === 1 ? "" : "s"} would receive this.`}
                </p>
              </div>
            </Card>

            {canWrite && id && (
              <div>
                <Button type="button" variant="outline" className="text-[var(--p-critical)]" disabled={busy} onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="size-4" aria-hidden /> Delete campaign
                </Button>
              </div>
            )}
          </div>

          <EmailPreview label={saved.title || "Campaign"} className="min-w-0 self-start" preview={preview} error={previewError} loading={loadingPreview} onRefresh={() => loadPreview(form)} />
        </div>
      </AdminPage>

      {picker && (
        <ResourcePicker
          key={picker}
          handle={handle}
          resource={picker}
          mode="single"
          search={search}
          selected={blockItem ? [blockItem] : []}
          onClose={() => setPicker(null)}
          onDone={(list) => {
            const chosen = list[0] ?? null;
            setBlockItem(chosen);
            setForm((f) => ({ ...f, productId: picker === "products" ? (chosen?.id ?? null) : null, collectionId: picker === "collections" ? (chosen?.id ?? null) : null }));
            setPicker(null);
          }}
        />
      )}

      <Dialog open={scheduling} onOpenChange={(open) => !open && setScheduling(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Schedule this campaign</DialogTitle>
            <DialogDescription>
              Times are in the store&apos;s zone ({timeZone}), at most {SCHEDULE_MAX_DAYS} days ahead. The queue runs every ten minutes, so a campaign goes out in the ten minutes after the time you pick,
              not on the second.
            </DialogDescription>
          </DialogHeader>
          <Field label="Send at" error={errors.scheduledAt?.[0] ?? null}>
            <Input type="datetime-local" value={scheduleAt} aria-label="Send at" onChange={(e) => setScheduleAt(e.target.value)} />
          </Field>
          {scheduledIso && <p className="text-xs text-[var(--p-text-subdued)]">Stored as {scheduledIso}.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setScheduling(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={busy || !scheduleAt} onClick={schedule}>
              Schedule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmSend} onOpenChange={setConfirmSend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send this campaign now?</AlertDialogTitle>
            <AlertDialogDescription>
              {audience?.reach ? `It goes to ${audience.reach.toLocaleString("en-US")} subscribed customer${audience.reach === 1 ? "" : "s"}.` : "It goes to everyone this audience reaches."} Recipients are
              resolved as it sends, so anyone who unsubscribes first is skipped. You can stop it, but not recall an email already on its way.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={sending}
              onClick={(e) => {
                e.preventDefault();
                sendNow();
              }}
            >
              {sending ? "Sending…" : "Send now"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this campaign?</AlertDialogTitle>
            <AlertDialogDescription>It is removed along with any test sends recorded for it. This can&apos;t be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(e) => {
                e.preventDefault();
                remove();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
