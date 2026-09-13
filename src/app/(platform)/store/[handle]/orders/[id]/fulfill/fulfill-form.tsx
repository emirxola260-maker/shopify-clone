"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { CircleAlert, ImageIcon, Info, Loader2, MapPin, Store, TriangleAlert, Truck } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Field, StatusBadge } from "@/components/admin/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { CARRIERS, hasTrackingPage } from "./carriers";
import { fulfillItemsAction } from "./actions";

export type FulfillLine = {
  /** FulfillmentOrderLineItem id */
  id: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  imageAlt: string | null;
  remaining: number;
  ordered: number;
};

export type FulfillFormProps = {
  handle: string;
  orderId: string;
  fulfillmentOrderId: string;
  /** FulfillmentOrder.status */
  status: "OPEN" | "IN_PROGRESS" | "SCHEDULED" | "ON_HOLD" | "INCOMPLETE" | "CLOSED" | "CANCELLED";
  deliveryMethodType: "SHIPPING" | "PICK_UP" | "LOCAL" | "NONE";
  deliveryMethod: string;
  locationName: string;
  locationAddress: string[];
  pickupInstructions: string | null;
  shippingAddress: string[];
  email: string | null;
  lines: FulfillLine[];
  /** Why the button is disabled (hold, schedule, cancelled order), shown as a banner. */
  blocked: { tone: "warning" | "critical" | "info"; title: string; body: string[] } | null;
  /** Other fulfillment orders of the order that still have items left. */
  others: { id: string; href: string; locationName: string; deliveryMethod: string; remaining: number; onHold: boolean }[];
};

type FormState = { quantities: Record<string, string>; trackingNumber: string; carrier: string; customCarrier: string; trackingUrl: string; notify: boolean };

const initialState = (lines: FulfillLine[], email: string | null): FormState => ({
  quantities: Object.fromEntries(lines.map((l) => [l.id, String(l.remaining)])),
  trackingNumber: "",
  carrier: "",
  customCarrier: "",
  trackingUrl: "",
  notify: Boolean(email),
});

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const SELECT = "h-8 w-full rounded-lg border border-input bg-white px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

export function FulfillForm(props: FulfillFormProps) {
  const { lines, blocked } = props;
  const router = useRouter();
  const [form, setForm] = useState(() => initialState(lines, props.email));
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const pickup = props.deliveryMethodType === "PICK_UP";
  const showTracking = props.deliveryMethodType === "SHIPPING" || props.deliveryMethodType === "LOCAL";
  const qty = (l: FulfillLine) => {
    const n = Number.parseInt(form.quantities[l.id] ?? "", 10);
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), l.remaining) : 0;
  };
  const selected = lines.reduce((sum, l) => sum + qty(l), 0);
  const remaining = lines.reduce((sum, l) => sum + l.remaining, 0);
  const orderHref = `/store/${props.handle}/orders/${props.orderId}`;
  const cta = pickup ? "Mark as ready for pickup" : "Fulfill items";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (blocked || selected === 0 || pending) return;
    const url = form.trackingUrl.trim();
    if (showTracking && url && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url)) {
      setError(null);
      setFieldErrors({ "tracking.url": ["Enter a valid URL, like https://example.com/track/123"] });
      return;
    }
    setError(null);
    setFieldErrors({});
    const company = form.carrier === "Other" ? form.customCarrier.trim() || null : form.carrier || null;
    const payload = {
      fulfillmentOrderId: props.fulfillmentOrderId,
      lines: lines.map((l) => ({ fulfillmentOrderLineItemId: l.id, quantity: qty(l) })),
      tracking: showTracking ? { company, number: form.trackingNumber.trim() || null, url: url || null } : null,
      notifyCustomer: form.notify,
    };
    start(async () => {
      const res = await fulfillItemsAction(props.handle, props.orderId, payload);
      if (!res.ok) {
        const fields = res.fieldErrors ?? {};
        setFieldErrors(fields);
        // field problems show next to their field; everything else (holds, stale quantities …) in the banner
        setError(Object.keys(fields).every((k) => k.startsWith("tracking.")) && Object.keys(fields).length ? null : res.error);
        return;
      }
      // Next keeps visited routes mounted (hidden): leave the form fresh for the next visit
      setForm(initialState(lines, props.email));
      toast.success(pickup ? "Marked as ready for pickup" : `${plural(selected, "item")} fulfilled`);
      router.push(orderHref);
    });
  };

  return (
    <form onSubmit={submit} noValidate aria-label="Fulfill items">
      <fieldset disabled={pending} className="m-0 min-w-0 border-0 p-0">
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-4">
            {blocked && (
              <Banner tone={blocked.tone} title={blocked.title}>
                {blocked.body.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </Banner>
            )}
            {error && (
              <Banner tone="critical" title="Couldn't fulfill these items" role="alert">
                <p>{error}</p>
              </Banner>
            )}

            <section className="p-card" aria-labelledby="fulfill-items-heading">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--p-border)] px-4 py-3">
                <h2 id="fulfill-items-heading" className="flex items-center gap-2 text-sm font-semibold">
                  {props.status === "ON_HOLD" ? (
                    <StatusBadge tone="warning">On hold</StatusBadge>
                  ) : props.status === "SCHEDULED" ? (
                    <StatusBadge tone="info">Scheduled</StatusBadge>
                  ) : (
                    <StatusBadge tone="warning">Unfulfilled</StatusBadge>
                  )}
                  <span className="font-normal text-[var(--p-text-subdued)]">{plural(remaining, "item")}</span>
                </h2>
                <p className="flex items-center gap-1 text-[13px] text-[var(--p-text-subdued)]">
                  <MapPin className="size-3.5" aria-hidden />
                  <span>
                    Location: <span className="text-[var(--p-text)]">{props.locationName}</span>
                  </span>
                </p>
              </header>
              <ul className="divide-y divide-[var(--p-border)]">
                {lines.map((l) => {
                  const inputId = `qty-${l.id}`;
                  return (
                    <li key={l.id} className="flex items-center gap-3 px-4 py-3">
                      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md border border-[var(--p-border)] bg-[var(--p-surface-secondary)]">
                        {l.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={l.imageUrl} alt={l.imageAlt ?? l.title} className="h-full w-full object-cover" />
                        ) : (
                          <ImageIcon className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium">{l.title}</p>
                        {l.variantTitle && <p className="truncate text-xs text-[var(--p-text-subdued)]">{l.variantTitle}</p>}
                        {l.sku && <p className="truncate text-xs text-[var(--p-text-subdued)]">SKU: {l.sku}</p>}
                        {l.ordered !== l.remaining && <p className="text-xs text-[var(--p-text-subdued)]">{l.ordered - l.remaining} of {l.ordered} already fulfilled or removed</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Input
                          id={inputId}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={l.remaining}
                          step={1}
                          aria-label={`Quantity to fulfill for ${l.title}${l.variantTitle ? ` (${l.variantTitle})` : ""}`}
                          aria-describedby={`${inputId}-of`}
                          className="h-8 w-16 text-right tabular-nums"
                          value={form.quantities[l.id] ?? ""}
                          onChange={(e) => set("quantities", { ...form.quantities, [l.id]: e.target.value })}
                          onBlur={() => set("quantities", { ...form.quantities, [l.id]: String(qty(l)) })}
                        />
                        <span id={`${inputId}-of`} className="min-w-10 text-[13px] text-[var(--p-text-subdued)]">
                          of {l.remaining}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>

            {showTracking && (
              <Card title="Tracking information">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Tracking number" htmlFor="trackingNumber" error={fieldErrors["tracking.number"]?.[0]}>
                    <Input id="trackingNumber" autoComplete="off" maxLength={100} value={form.trackingNumber} onChange={(e) => set("trackingNumber", e.target.value)} />
                  </Field>
                  <Field label="Shipping carrier" htmlFor="carrier" error={fieldErrors["tracking.company"]?.[0]}>
                    <select id="carrier" className={SELECT} value={form.carrier} onChange={(e) => set("carrier", e.target.value)}>
                      <option value="">Select a carrier</option>
                      {CARRIERS.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {form.carrier === "Other" && (
                    <Field label="Carrier name" htmlFor="customCarrier" className="sm:col-span-2">
                      <Input id="customCarrier" maxLength={100} value={form.customCarrier} onChange={(e) => set("customCarrier", e.target.value)} />
                    </Field>
                  )}
                  <Field
                    label="Tracking URL"
                    htmlFor="trackingUrl"
                    className="sm:col-span-2"
                    error={fieldErrors["tracking.url"]?.[0]}
                    help={hasTrackingPage(form.carrier) ? `Optional. Leave blank to link to the ${form.carrier} tracking page.` : "Optional"}
                  >
                    <Input
                      id="trackingUrl"
                      inputMode="url"
                      autoComplete="off"
                      placeholder="https://"
                      aria-invalid={Boolean(fieldErrors["tracking.url"])}
                      value={form.trackingUrl}
                      onChange={(e) => set("trackingUrl", e.target.value)}
                    />
                  </Field>
                </div>
              </Card>
            )}
          </div>

          <div className="min-w-0 space-y-4">
            <DeliveryCard {...props} />

            <Card title="Summary">
              <div className="space-y-3 text-[13px]">
                <div className="space-y-1">
                  <p className="flex items-center gap-1.5 text-[var(--p-text-subdued)]">
                    {pickup ? <Store className="size-3.5" aria-hidden /> : <Truck className="size-3.5" aria-hidden />}
                    {pickup ? "Ready for pickup at" : "Fulfilling from"} {props.locationName}
                  </p>
                  <p aria-live="polite">
                    {selected} of {plural(remaining, "item")}
                  </p>
                </div>
                <div className="flex items-start gap-2 border-t border-[var(--p-border)] pt-3">
                  <Checkbox id="notifyCustomer" className="mt-0.5" checked={form.notify} disabled={!props.email} onCheckedChange={(v) => set("notify", v === true)} />
                  <div className="space-y-1">
                    <Label htmlFor="notifyCustomer" className="text-[13px] leading-snug font-normal">
                      Send a notification to the customer
                    </Label>
                    <p className="text-xs text-[var(--p-text-subdued)]">
                      {props.email
                        ? pickup
                          ? `We'll email ${props.email} that the order is ready for pickup.`
                          : `We'll email ${props.email} the shipment details.`
                        : "This order has no email address."}
                    </p>
                  </div>
                </div>
                <Button type="submit" className="w-full" disabled={Boolean(blocked) || selected === 0} aria-busy={pending}>
                  {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  {cta}
                </Button>
              </div>
            </Card>

            {props.others.length > 0 && (
              <Card title="More items to fulfill">
                <ul className="space-y-2 text-[13px]">
                  {props.others.map((o) => (
                    <li key={o.id}>
                      <Link href={o.href} className="text-[var(--p-link)] hover:underline">
                        {plural(o.remaining, "item")} at {o.locationName}
                      </Link>
                      <p className="text-xs text-[var(--p-text-subdued)]">
                        {o.deliveryMethod}
                        {o.onHold ? " · On hold" : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
      </fieldset>
    </form>
  );
}

function DeliveryCard(props: FulfillFormProps) {
  const method = (
    <div className="space-y-1 border-t border-[var(--p-border)] pt-3">
      <h3 className="text-[13px] font-semibold">Delivery method</h3>
      <p>{props.deliveryMethod}</p>
    </div>
  );
  if (props.deliveryMethodType === "PICK_UP") {
    return (
      <Card title="Pickup location">
        <div className="space-y-3 text-[13px]">
          <address className="not-italic">
            <p className="font-medium">{props.locationName}</p>
            {props.locationAddress.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </address>
          {props.pickupInstructions && <p className="text-xs text-[var(--p-text-subdued)]">{props.pickupInstructions}</p>}
          {method}
        </div>
      </Card>
    );
  }
  if (props.deliveryMethodType === "NONE") {
    return (
      <Card title="Delivery method">
        <p className="text-[13px]">{props.deliveryMethod}</p>
      </Card>
    );
  }
  return (
    <Card title="Shipping address">
      <div className="space-y-3 text-[13px]">
        {props.shippingAddress.length ? (
          <address className="not-italic">
            {props.shippingAddress.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </address>
        ) : (
          <p className="text-[var(--p-text-subdued)]">No shipping address</p>
        )}
        {method}
      </div>
    </Card>
  );
}

const BANNER_TONES = {
  warning: { box: "border-[#ffd79d] bg-[var(--p-warning-bg)] text-[#4f4700]", Icon: TriangleAlert },
  critical: { box: "border-[#fcb9b0] bg-[var(--p-critical-bg)] text-[#8e1f0b]", Icon: CircleAlert },
  info: { box: "border-[#a8d8ff] bg-[var(--p-info-bg)] text-[#00527c]", Icon: Info },
} as const;

function Banner({ tone, title, role = "status", children }: { tone: keyof typeof BANNER_TONES; title: string; role?: "status" | "alert"; children: React.ReactNode }) {
  const { box, Icon } = BANNER_TONES[tone];
  return (
    <div role={role} className={cn("flex gap-2 rounded-xl border px-4 py-3 text-[13px]", box)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="space-y-1">
        <p className="font-semibold">{title}</p>
        {children}
      </div>
    </div>
  );
}
