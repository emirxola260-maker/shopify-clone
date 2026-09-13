"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { ChevronDown, Lock, Package, Tag, Truck, X } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { CheckoutActionResult, CheckoutView } from "@/server/modules/checkout/types";
import {
  applyDiscountCodeAction,
  beginCardPaymentAction,
  completeManualAction,
  finalizeCardPaymentAction,
  removeDiscountCodeAction,
  selectDeliveryAction,
  setContactAction,
  setDeliveryModeAction,
  setShippingAddressAction,
} from "@/storefront/checkout-actions";

const stripePromises = new Map<string, Promise<Stripe | null>>();
const stripeFor = (key: string) => {
  if (!stripePromises.has(key)) stripePromises.set(key, loadStripe(key));
  return stripePromises.get(key)!;
};

type Address = NonNullable<CheckoutView["shippingAddress"]>;
const emptyAddress = (country: string): Address => ({ firstName: null, lastName: "", company: null, address1: "", address2: null, city: "", province: null, provinceCode: null, country: null, countryCode: country, zip: null, phone: null });

const inputClass =
  "h-12 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)] bg-transparent px-3 text-[15px] outline-none focus:border-[var(--sf-text)] aria-[invalid=true]:border-[var(--sf-sale)]";

export function CheckoutPage({ storeId, base, initial, defaultCountry }: { storeId: string; base: string; initial: CheckoutView; defaultCountry: string }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [email, setEmail] = useState(initial.email ?? "");
  const [marketing, setMarketing] = useState(initial.acceptsMarketing || initial.settings.marketingConsentPrechecked);
  const [address, setAddress] = useState<Address>(initial.shippingAddress ?? emptyAddress(defaultCountry));
  const [code, setCode] = useState("");
  const [methodId, setMethodId] = useState(initial.paymentMethods[0]?.id ?? "");
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const money = (n: number) => formatMoney(n, view.currencyCode);

  const method = view.paymentMethods.find((m) => m.id === methodId) ?? view.paymentMethods[0];
  const addressSaved = Boolean(view.shippingAddress);
  const deliveryReady = !view.requiresShipping || (view.selectedDeliveryHandle != null && !view.unshippable);
  const readyToPay = Boolean(view.email) && (view.deliveryMode === "PICKUP" || !view.requiresShipping || addressSaved) && deliveryReady && view.problems.length === 0;

  /** Apply an action result: keep the new view, surface errors. */
  const apply = <T,>(res: CheckoutActionResult<T>) => {
    if (res.view) setView(res.view);
    if (!res.ok) {
      setError(res.error);
      setFieldErrors(res.fieldErrors ?? {});
      return false;
    }
    setError(null);
    setFieldErrors({});
    return true;
  };

  // card payments: create or refresh the PaymentIntent whenever the total changes
  const cardSelected = method?.kind === "STRIPE" && Boolean(view.stripePublishableKey);
  useEffect(() => {
    if (!cardSelected || !readyToPay) return;
    let cancelled = false;
    beginCardPaymentAction(storeId).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data && typeof res.data === "object" && "clientSecret" in res.data) setClientSecret((res.data as { clientSecret: string }).clientSecret);
      else if (!res.ok) setError(res.error);
    });
    return () => {
      cancelled = true;
    };
  }, [cardSelected, readyToPay, view.totals.total, storeId]);

  const saveContact = () => {
    if (!email || email === view.email) return;
    start(async () => void apply(await setContactAction(storeId, { email, acceptsMarketing: marketing })));
  };

  const saveAddress = () =>
    start(async () => {
      if (email && email !== view.email) apply(await setContactAction(storeId, { email, acceptsMarketing: marketing }));
      apply(await setShippingAddressAction(storeId, address));
    });

  const completeManual = () =>
    start(async () => {
      if (email !== view.email) {
        const ok = apply(await setContactAction(storeId, { email, acceptsMarketing: marketing }));
        if (!ok) return;
      }
      const res = await completeManualAction(storeId, method!.id);
      if (!apply(res) || !res.ok) return;
      const token = (res.data as { orderToken?: string } | undefined)?.orderToken;
      if (token) router.replace(`${base}/orders/${token}`);
    });

  const field = (name: keyof Address, label: string, opts: { required?: boolean; autoComplete?: string; className?: string } = {}) => (
    <label className={cn("block", opts.className)}>
      <span className="sr-only">{label}</span>
      <input
        className={inputClass}
        placeholder={`${label}${opts.required === false ? " (optional)" : ""}`}
        aria-label={label}
        aria-invalid={Boolean(fieldErrors[name])}
        autoComplete={opts.autoComplete}
        value={(address[name] as string | null) ?? ""}
        onChange={(e) => setAddress((a) => ({ ...a, [name]: e.target.value }))}
      />
      {fieldErrors[name] && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors[name][0]}</span>}
    </label>
  );

  const summary = (
    <div className="space-y-5">
      <ul className="space-y-4">
        {view.lines.map((l) => (
          <li key={l.id} className="flex items-center gap-4 text-sm">
            <span className="relative size-16 shrink-0 rounded-[calc(var(--sf-radius)*0.8)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {l.imageUrl && <img src={l.imageUrl} alt="" className="h-full w-full rounded-[calc(var(--sf-radius)*0.8)] object-cover" />}
              <span className="absolute -right-2 -top-2 grid size-5 place-items-center rounded-full bg-[color-mix(in_srgb,var(--sf-text)_65%,transparent)] text-[11px] text-white">{l.quantity}</span>
            </span>
            <span className="flex-1">
              {l.title}
              {l.variantTitle && <span className="block text-xs opacity-60">{l.variantTitle}</span>}
              {!l.available && <span className="block text-xs text-[var(--sf-sale)]">Not available in this quantity</span>}
            </span>
            <span className="text-right">
              {l.discountedTotal !== l.originalTotal && <s className="block text-xs opacity-50">{money(l.originalTotal)}</s>}
              {money(l.discountedTotal)}
            </span>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!code.trim()) return;
          start(async () => {
            if (apply(await applyDiscountCodeAction(storeId, code))) setCode("");
          });
        }}
      >
        <input className={inputClass} placeholder="Discount code or gift card" aria-label="Discount code" value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit" disabled={pending || !code.trim()} className="rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)] px-4 text-sm font-medium disabled:opacity-50">
          Apply
        </button>
      </form>
      {view.discountCodes.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {view.discountCodes.map((d) => (
            <li key={d.code} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs", d.applicable ? "bg-[var(--sf-muted)]" : "bg-[color-mix(in_srgb,var(--sf-sale)_12%,transparent)] text-[var(--sf-sale)]")}>
              <Tag className="size-3" />
              {d.code}
              {!d.applicable && d.reason && <span className="opacity-80">· {d.reason}</span>}
              <button type="button" aria-label={`Remove ${d.code}`} onClick={() => start(async () => void apply(await removeDiscountCodeAction(storeId, d.code)))}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <dl className="space-y-2 text-sm">
        <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(view.totals.subtotal)}</dd></div>
        {view.totals.lineDiscounts + view.totals.orderDiscount > 0 && (
          <div className="flex justify-between"><dt>Discounts</dt><dd>-{money(view.totals.lineDiscounts + view.totals.orderDiscount)}</dd></div>
        )}
        {view.automaticDiscounts.map((d) => (
          <div key={d.title} className="flex justify-between text-xs opacity-70"><dt>{d.title}</dt><dd>-{money(d.amount)}</dd></div>
        ))}
        {view.requiresShipping && (
          <div className="flex justify-between">
            <dt>{view.deliveryMode === "PICKUP" ? "Pickup" : "Shipping"}</dt>
            <dd>{view.totals.shipping == null ? <span className="opacity-60">Enter shipping address</span> : view.totals.shipping === 0 ? "Free" : money(view.totals.shipping)}</dd>
          </div>
        )}
        {!view.taxesIncluded && (
          <div className="flex justify-between"><dt>Estimated taxes</dt><dd>{money(view.totals.tax)}</dd></div>
        )}
        <div className="flex items-baseline justify-between pt-2 text-lg font-semibold">
          <dt>Total</dt>
          <dd>
            <span className="mr-1.5 text-xs font-normal opacity-60">{view.currencyCode}</span>
            {money(view.totals.total)}
          </dd>
        </div>
        {view.taxesIncluded && view.totals.tax > 0 && <p className="text-right text-xs opacity-60">Including {money(view.totals.tax)} in taxes</p>}
      </dl>
    </div>
  );

  return (
    <div className="mx-auto grid max-w-[1100px] lg:grid-cols-[1fr_440px]">
      <button type="button" onClick={() => setSummaryOpen((o) => !o)} className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-muted)] px-5 py-4 text-sm lg:hidden" aria-expanded={summaryOpen}>
        <span className="inline-flex items-center gap-1">
          {summaryOpen ? "Hide" : "Show"} order summary <ChevronDown className={cn("size-4 transition", summaryOpen && "rotate-180")} />
        </span>
        <span className="font-semibold">{money(view.totals.total)}</span>
      </button>
      {summaryOpen && <div className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-muted)] p-5 lg:hidden">{summary}</div>}

      <div className={cn("space-y-8 px-5 py-8 lg:pr-12", pending && "opacity-80")}>
        {view.problems.length > 0 && (
          <div role="alert" className="rounded-[var(--sf-radius)] border border-[var(--sf-sale)] p-4 text-sm text-[var(--sf-sale)]">
            {view.problems.map((p) => (
              <p key={p}>{p}</p>
            ))}
            <a href={`${base}/cart`} className="mt-2 inline-block underline underline-offset-4">Return to cart</a>
          </div>
        )}

        <section aria-labelledby="contact-h" className="space-y-3">
          <h2 id="contact-h" className="text-xl font-semibold">Contact</h2>
          <label className="block">
            <span className="sr-only">Email</span>
            <input className={inputClass} type="email" autoComplete="email" placeholder="Email" aria-label="Email" aria-invalid={Boolean(fieldErrors.email)} value={email} onChange={(e) => setEmail(e.target.value)} onBlur={saveContact} />
            {fieldErrors.email && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors.email[0]}</span>}
          </label>
          {view.settings.showMarketingOption && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} /> Email me with news and offers
            </label>
          )}
        </section>

        {view.requiresShipping && (
          <section aria-labelledby="delivery-h" className="space-y-3">
            <h2 id="delivery-h" className="text-xl font-semibold">Delivery</h2>
            {view.pickupAvailable && (
              <div role="radiogroup" aria-label="Delivery method" className="grid grid-cols-2 overflow-hidden rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)]">
                {(["SHIP", "PICKUP"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={view.deliveryMode === mode}
                    onClick={() => start(async () => void apply(await setDeliveryModeAction(storeId, mode)))}
                    className={cn("flex items-center justify-center gap-2 py-3 text-sm", view.deliveryMode === mode && "bg-[var(--sf-muted)] font-medium")}
                  >
                    {mode === "SHIP" ? <Truck className="size-4" /> : <Package className="size-4" />} {mode === "SHIP" ? "Ship" : "Pick up"}
                  </button>
                ))}
              </div>
            )}
            {view.deliveryMode === "SHIP" && (
              <div className="grid grid-cols-2 gap-3">
                <label className="col-span-2 block">
                  <span className="sr-only">Country/Region</span>
                  <select className={inputClass} aria-label="Country/Region" autoComplete="country" value={address.countryCode} onChange={(e) => setAddress((a) => ({ ...a, countryCode: e.target.value }))}>
                    {view.countries.map((c) => (
                      <option key={c.code} value={c.code}>{c.name}</option>
                    ))}
                  </select>
                </label>
                {field("firstName", "First name", { required: view.settings.nameRequirement === "FULL_NAME", autoComplete: "given-name" })}
                {field("lastName", "Last name", { autoComplete: "family-name" })}
                {view.settings.company !== "HIDDEN" && field("company", "Company", { required: view.settings.company === "REQUIRED", autoComplete: "organization", className: "col-span-2" })}
                {field("address1", "Address", { autoComplete: "address-line1", className: "col-span-2" })}
                {view.settings.address2 !== "HIDDEN" && field("address2", "Apartment, suite, etc.", { required: view.settings.address2 === "REQUIRED", autoComplete: "address-line2", className: "col-span-2" })}
                {field("city", "City", { autoComplete: "address-level2" })}
                {field("zip", "Postal code", { autoComplete: "postal-code" })}
                {field("provinceCode", "State / province", { required: false, autoComplete: "address-level1" })}
                {view.settings.phone !== "HIDDEN" && field("phone", "Phone", { required: view.settings.phone === "REQUIRED", autoComplete: "tel" })}
                <button type="button" onClick={saveAddress} disabled={pending} className="sf-button col-span-2">
                  {addressSaved ? "Update address" : "Continue to shipping"}
                </button>
              </div>
            )}
          </section>
        )}

        {view.requiresShipping && (view.deliveryMode === "PICKUP" || addressSaved) && (
          <section aria-labelledby="method-h" className="space-y-3">
            <h2 id="method-h" className="text-xl font-semibold">{view.deliveryMode === "PICKUP" ? "Pickup location" : "Shipping method"}</h2>
            {view.unshippable ? (
              <p className="rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-4 text-sm">We don&apos;t ship to this address yet. Try a different address.</p>
            ) : (
              <div role="radiogroup" aria-label="Shipping method" className="divide-y divide-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] overflow-hidden rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)]">
                {view.deliveryOptions.map((o) => (
                  <label key={o.handle} className={cn("flex cursor-pointer items-center gap-3 px-4 py-3 text-sm", view.selectedDeliveryHandle === o.handle && "bg-[var(--sf-muted)]")}>
                    <input type="radio" name="delivery" checked={view.selectedDeliveryHandle === o.handle} onChange={() => start(async () => void apply(await selectDeliveryAction(storeId, o.handle)))} />
                    <span className="flex-1">
                      {o.title}
                      {o.description && <span className="block text-xs opacity-60">{o.description}</span>}
                    </span>
                    <span className="font-medium">{o.price === 0 ? "Free" : money(o.price)}</span>
                  </label>
                ))}
              </div>
            )}
          </section>
        )}

        <section aria-labelledby="payment-h" className="space-y-3">
          <h2 id="payment-h" className="text-xl font-semibold">Payment</h2>
          <p className="flex items-center gap-1.5 text-xs opacity-60"><Lock className="size-3" /> All transactions are secure.</p>
          {view.paymentMethods.length === 0 ? (
            <p className="rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-4 text-sm">This store can&apos;t accept payments right now.</p>
          ) : (
            <div role="radiogroup" aria-label="Payment method" className="divide-y divide-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] overflow-hidden rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)]">
              {view.paymentMethods.map((m) => (
                <div key={m.id}>
                  <label className={cn("flex cursor-pointer items-center gap-3 px-4 py-3 text-sm", methodId === m.id && "bg-[var(--sf-muted)]")}>
                    <input type="radio" name="payment" checked={methodId === m.id} onChange={() => setMethodId(m.id)} />
                    {m.name}
                  </label>
                  {methodId === m.id && m.kind === "MANUAL" && m.details && <p className="whitespace-pre-line px-4 pb-4 text-sm opacity-75">{m.details}</p>}
                  {methodId === m.id && m.kind === "STRIPE" && (
                    <div className="px-4 pb-4">
                      {!readyToPay ? (
                        <p className="text-sm opacity-60">Complete your contact and delivery details to pay by card.</p>
                      ) : clientSecret && view.stripePublishableKey ? (
                        <Elements stripe={stripeFor(view.stripePublishableKey)} options={{ clientSecret, appearance: { theme: "stripe" } }}>
                          <CardPayment
                            base={base}
                            total={money(view.totals.total)}
                            onError={setError}
                            onFinalize={async (paymentIntentId) => {
                              const res = await finalizeCardPaymentAction(storeId, paymentIntentId);
                              if (!apply(res) || !res.ok) return;
                              const token = (res.data as { orderToken?: string } | undefined)?.orderToken;
                              if (token) router.replace(`${base}/orders/${token}`);
                            }}
                          />
                        </Elements>
                      ) : (
                        <p className="text-sm opacity-60">Loading secure payment form…</p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {error && (
          <p role="alert" className="text-sm text-[var(--sf-sale)]">{error}</p>
        )}

        {method?.kind === "MANUAL" && (
          <button type="button" onClick={completeManual} disabled={pending || !readyToPay || !email} className="sf-button h-14 w-full text-base disabled:opacity-50">
            {pending ? "Processing…" : "Complete order"}
          </button>
        )}
        <a href={`${base}/cart`} className="block text-center text-sm underline underline-offset-4 opacity-70">Return to cart</a>
      </div>

      <aside className="hidden border-l border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-muted)] px-8 py-8 lg:block">
        <div className="sticky top-8">{summary}</div>
      </aside>
    </div>
  );
}

/** Stripe Payment Element + "Pay now". Redirect-based methods come back via /checkout/processing. */
function CardPayment({ base, total, onError, onFinalize }: { base: string; total: string; onError: (m: string | null) => void; onFinalize: (paymentIntentId: string) => Promise<void> }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const returnUrl = useMemo(() => (typeof window === "undefined" ? "" : `${window.location.origin}${base}/checkout/processing`), [base]);
  return (
    <div className="space-y-4">
      <PaymentElement options={{ layout: "tabs" }} />
      <button
        type="button"
        disabled={!stripe || !elements || busy}
        className="sf-button h-14 w-full text-base disabled:opacity-50"
        onClick={async () => {
          if (!stripe || !elements) return;
          setBusy(true);
          onError(null);
          const { error, paymentIntent } = await stripe.confirmPayment({ elements, confirmParams: { return_url: returnUrl }, redirect: "if_required" });
          if (error) {
            onError(error.message ?? "Your payment could not be processed");
            setBusy(false);
            return;
          }
          if (paymentIntent) await onFinalize(paymentIntent.id);
          setBusy(false);
        }}
      >
        {busy ? "Processing…" : `Pay now · ${total}`}
      </button>
    </div>
  );
}
