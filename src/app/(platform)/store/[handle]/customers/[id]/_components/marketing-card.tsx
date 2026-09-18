"use client";

import { useLayoutEffect, useState } from "react";
import { MailWarning, Pencil } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MARKETING_STATE_LABELS, OPT_IN_LEVEL_LABELS } from "@/lib/customers/format";
import { EMAIL_MARKETING_STATES, MARKETING_OPT_IN_LEVELS, type EditableMarketingState, type MarketingOptInLevel } from "@/lib/customers/schemas";
import { MarketingBadge } from "../../_lib/badges";
import { selectClass } from "../../_lib/address-fields";
import { useCustomerAction } from "../../_lib/use-customer-action";
import { updateConsentAction } from "../actions";
import { removeSuppressionAction } from "../suppression-actions";
import type { MarketingView } from "./types";

/**
 * What the store's email provider said about this address, when it said never to use it again.
 * `reasonLabel` is the suppression list's own sentence; `sinceLabel` is when it started.
 */
export type SuppressionView = { reasonLabel: string; sinceLabel: string };

/** Email marketing consent: status, opt-in level and when it last changed, with an edit dialog. */
export function MarketingCard({
  handle,
  customerId,
  marketing,
  suppression,
  canWrite,
}: {
  handle: string;
  customerId: string;
  marketing: MarketingView;
  suppression: SuppressionView | null;
  canWrite: boolean;
}) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => () => setOpen(false), []);
  const showLevel = marketing.state === "SUBSCRIBED" || marketing.state === "PENDING";
  return (
    <>
      <Card
        title="Marketing"
        actions={
          // no control once the person has been redacted: there is no address to send to, and
          // REDACTED is not a consent a staff member may overwrite
          canWrite &&
          !marketing.redacted && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Edit marketing settings" onClick={() => setOpen(true)}>
              <Pencil aria-hidden />
            </Button>
          )
        }
      >
        <div className="space-y-1.5 text-[13px]" data-testid="customer-marketing">
          <div className="flex items-center justify-between gap-2">
            <span>Email</span>
            <MarketingBadge state={marketing.state} />
          </div>
          {showLevel && <p className="text-[var(--p-text-subdued)]">{OPT_IN_LEVEL_LABELS[marketing.optInLevel]}</p>}
          {marketing.redacted && (
            <p className="text-[var(--p-text-subdued)]">This customer&rsquo;s personal data was redacted. No marketing email can reach them; mail about an order still goes to that order&rsquo;s own address.</p>
          )}
          <p className="text-xs text-[var(--p-text-subdued)]">{marketing.updatedLabel ? `Consent updated ${marketing.updatedLabel}` : "Consent never recorded"}</p>
          {suppression && <SuppressionNotice handle={handle} customerId={customerId} suppression={suppression} canWrite={canWrite} />}
        </div>
      </Card>
      {open && <ConsentDialog handle={handle} customerId={customerId} marketing={marketing} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The address is on the store's suppression list, so nothing — a campaign or an order confirmation —
 * will reach it until somebody says otherwise.
 *
 * It belongs on this card rather than on the delivery log for two reasons. A merchant who notices
 * that a customer stopped receiving email looks at the customer, next to the other answer to "may we
 * email this person"; and the delivery log is a rolling window that the retention sweep prunes, so
 * the bounce that caused a months-old suppression is no longer in it while the suppression itself
 * still stops every send.
 */
function SuppressionNotice({ handle, customerId, suppression, canWrite }: { handle: string; customerId: string; suppression: SuppressionView; canWrite: boolean }) {
  const { pending, run } = useCustomerAction();
  const allowAgain = () =>
    run(() => removeSuppressionAction(handle, customerId), {
      success: (res) => (res.removed ? "Email to this customer was allowed again" : "This address was not on the suppression list"),
    });
  return (
    <div className="mt-2 space-y-1.5 rounded-lg border border-[var(--p-critical)]/40 bg-[var(--p-critical-bg)] px-3 py-2 text-[#8e1f0b]" data-testid="customer-email-suppressed">
      <p className="flex items-center gap-1.5 font-medium">
        <MailWarning className="size-3.5 shrink-0" aria-hidden />
        No email is being sent to this address
      </p>
      <p>{suppression.reasonLabel}.</p>
      <p className="text-xs">Stopped {suppression.sinceLabel}</p>
      {canWrite && (
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={allowAgain}>
          {pending ? "Allowing…" : "Allow email again"}
        </Button>
      )}
    </div>
  );
}

function ConsentDialog({ handle, customerId, marketing, onClose }: { handle: string; customerId: string; marketing: MarketingView; onClose: () => void }) {
  const [state, setState] = useState<EditableMarketingState>(marketing.editableState);
  const [level, setLevel] = useState<MarketingOptInLevel>(marketing.editableOptInLevel === "UNKNOWN" && marketing.editableState !== "SUBSCRIBED" ? "SINGLE_OPT_IN" : marketing.editableOptInLevel);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useCustomerAction();
  const needsEmail = (state === "SUBSCRIBED" || state === "PENDING") && !marketing.hasEmail;
  const save = () =>
    run(() => updateConsentAction(handle, customerId, { state, optInLevel: level }), {
      success: (res) => (res.changed ? "Marketing settings saved" : "No changes to save"),
      onError: (res) => {
        const message = res.fieldErrors?.state?.[0] ?? res.fieldErrors?.optInLevel?.[0] ?? null;
        setError(message);
        return Boolean(message);
      },
      onSuccess: onClose,
    });
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit marketing settings</DialogTitle>
          <DialogDescription>Only record a subscription when the customer agreed to receive marketing emails.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field label="Email subscription status" htmlFor="consent-state" error={error ?? (needsEmail ? "Add an email address before subscribing this customer" : null)}>
            <select id="consent-state" className={selectClass} value={state} onChange={(e) => (setState(e.target.value as EditableMarketingState), setError(null))}>
              {EMAIL_MARKETING_STATES.map((s) => (
                <option key={s} value={s}>
                  {MARKETING_STATE_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Opt-in level" htmlFor="consent-level" help="Confirmed opt-in means the customer confirmed the subscription from an email.">
            <select id="consent-level" className={selectClass} value={level} onChange={(e) => setLevel(e.target.value as MarketingOptInLevel)}>
              {MARKETING_OPT_IN_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {OPT_IN_LEVEL_LABELS[l]}
                </option>
              ))}
            </select>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
