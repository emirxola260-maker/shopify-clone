"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Gift, Lock, Package, Tag, Truck, X } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { findProvince, provinceLabel, provincesFor } from "@/lib/provinces";
import type { CheckoutActionResult, CheckoutView } from "@/server/modules/checkout/types";
import {
  applyDiscountCodeAction,
  beginCardPaymentAction,
  completeManualAction,
  finalizeCardPaymentAction,
  removeDiscountCodeAction,
  removeGiftCardAction,
  selectDeliveryAction,
  setContactAction,
  setDeliveryModeAction,
  setShippingAddressAction,
} from "@/storefront/checkout-actions";
import { logoutCustomerAction } from "@/storefront/account/actions";
import { CardPaymentForm } from "./card-payment";

type Address = NonNullable<CheckoutView["shippingAddress"]>;
const emptyAddress = (country: string): Address => ({ firstName: null, lastName: "", company: null, address1: "", address2: null, city: "", province: null, provinceCode: null, country: null, countryCode: country, zip: null, phone: null });

/** The address the form edits: a saved state/province ("IL", "Illinois") is matched to the country's list. */
function formAddress(saved: Address | null, defaultCountry: string): Address {
  if (!saved) return emptyAddress(defaultCountry);
  const match = findProvince(saved.countryCode, saved.provinceCode) ?? findProvince(saved.countryCode, saved.province);
  return match ? { ...saved, provinceCode: match.code, province: match.name } : saved;
}

/** Consent to show: the cart's saved choice once it has an email, otherwise the store's default. */
const consentFor = (v: CheckoutView) => v.settings.showMarketingOption && (v.email ? v.acceptsMarketing : v.settings.marketingConsentPrechecked);

const blank = (v: string | null) => !v || !v.trim();

/**
 * What the server would reject in the address (same messages), plus the state/province the list
 * requires, so every missing field is flagged at once instead of one round trip at a time.
 */
function addressErrors(a: Address, settings: CheckoutView["settings"]) {
  const errors: Record<string, string[]> = {};
  if (settings.nameRequirement === "FULL_NAME" && blank(a.firstName)) errors.firstName = ["Enter a first name"];
  if (blank(a.lastName)) errors.lastName = ["Enter a last name"];
  if (settings.company === "REQUIRED" && blank(a.company)) errors.company = ["Enter a company name"];
  if (blank(a.address1)) errors.address1 = ["Enter an address"];
  if (settings.address2 === "REQUIRED" && blank(a.address2)) errors.address2 = ["Enter an apartment, suite, etc."];
  if (blank(a.city)) errors.city = ["Enter a city"];
  const provinces = provincesFor(a.countryCode);
  if (provinces && !provinces.some((p) => p.code === a.provinceCode)) errors.provinceCode = [`Select a ${provinceLabel(a.countryCode).toLowerCase()}`];
  if (settings.phone === "REQUIRED" && blank(a.phone)) errors.phone = ["Enter a phone number"];
  return errors;
}

const without = (errors: Record<string, string[]>, ...keys: string[]) => Object.fromEntries(Object.entries(errors).filter(([k]) => !keys.includes(k)));

const ORDER_CHANGED = "Your order changed. Review the new total and pay again.";
const CONNECTION_ERROR = "We couldn't reach the store. Check your connection and try again.";

const inputClass =
  "h-12 w-full rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)] bg-transparent px-3 text-[15px] outline-none focus:border-[var(--sf-text)] aria-[invalid=true]:border-[var(--sf-sale)]";

/** A card payment for one version of the checkout (paymentKey): its client secret, or why it failed. */
type CardState = { key: string; clientSecret: string | null; error: string | null };

export function CheckoutPage({ storeId, base, initial, defaultCountry }: { storeId: string; base: string; initial: CheckoutView; defaultCountry: string }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [email, setEmail] = useState(initial.email ?? "");
  const [marketing, setMarketing] = useState(() => consentFor(initial));
  const [address, setAddress] = useState<Address>(() => formAddress(initial.shippingAddress, defaultCountry));
  const [code, setCode] = useState("");
  const [methodId, setMethodId] = useState(initial.paymentMethods[0]?.id ?? "");
  const [card, setCard] = useState<CardState | null>(null);
  // Bumped after every successful checkout change: the server cancels the open intent on each one,
  // even when nothing that is charged changed (same address saved again, a quantity changed and back).
  const [cardEpoch, setCardEpoch] = useState(0);
  const [summaryOpen, setSummaryOpen] = useState(false);
  /** REQUIRED stores only: the logout warning, shown before the account is unlinked (never after). */
  const [confirmLogout, setConfirmLogout] = useState(false);
  const columnRef = useRef<HTMLDivElement>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);

  // Next keeps this page mounted between visits (and across router.refresh()), so a fresh server view
  // replaces everything that was derived from the previous one. A message queued before our own
  // refresh (see orderChanged) survives it.
  const [synced, setSynced] = useState(initial);
  const [noticeAfterRefresh, setNoticeAfterRefresh] = useState<string | null>(null);
  if (initial !== synced) {
    setSynced(initial);
    setView(initial);
    setEmail(initial.email ?? "");
    setMarketing(consentFor(initial));
    setAddress(formAddress(initial.shippingAddress, defaultCountry));
    setMethodId((id) => (initial.paymentMethods.some((m) => m.id === id) ? id : (initial.paymentMethods[0]?.id ?? "")));
    setError(noticeAfterRefresh);
    setNoticeAfterRefresh(null);
    setFieldErrors({});
    setCardEpoch((n) => n + 1);
  }

  // keyboard and screen-reader users land on the first field that needs fixing
  useEffect(() => {
    if (focusInvalid) columnRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [focusInvalid]);

  const money = (n: number) => formatMoney(n, view.currencyCode);
  const method = view.paymentMethods.find((m) => m.id === methodId) ?? view.paymentMethods[0];
  const addressSaved = Boolean(view.shippingAddress);
  const pickupMode = view.deliveryMode === "PICKUP";
  const deliveryReady = !view.requiresShipping || (view.selectedDeliveryHandle != null && !view.unshippable);
  const readyToPay = Boolean(view.email) && (pickupMode || !view.requiresShipping || addressSaved) && deliveryReady && view.problems.length === 0;
  const typedEmail = email.trim();
  /** The contact fields differ from what the cart has saved. */
  const contactDirty = typedEmail.toLowerCase() !== (view.email ?? "") || marketing !== view.acceptsMarketing;
  const provinces = provincesFor(address.countryCode);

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

  /** Apply the result of a checkout change; a successful one retired the open card payment on the server. */
  const change = <T,>(res: CheckoutActionResult<T>) => {
    const ok = apply(res);
    if (ok) setCardEpoch((n) => n + 1);
    return ok;
  };

  /** A change the buyer submitted (not a blur): rejected fields also take the focus. */
  const submitted = <T,>(res: CheckoutActionResult<T>) => {
    const ok = change(res);
    if (!res.ok && res.fieldErrors) setFocusInvalid((n) => n + 1);
    return ok;
  };

  /**
   * Run checkout work in a transition; a request that fails outright shows a message instead of an
   * error page. The server may still have made the change, so an open card payment is renewed too.
   */
  const act = (work: () => Promise<unknown>) =>
    start(async () => {
      try {
        await work();
      } catch {
        setError(CONNECTION_ERROR);
        setCardEpoch((n) => n + 1);
      }
    });

  const logOut = () =>
    act(async () => {
      const res = await logoutCustomerAction();
      if (!res.ok) return setError(res.error);
      setConfirmLogout(false);
      router.refresh();
    });

  // Card payments: every change to what would be charged gives the view a new paymentKey, and every
  // checkout change bumps cardEpoch (the server cancels the open intent on each), so a fresh intent is
  // requested for each version of the checkout. The intent is created for the cart as the server has
  // it: its view comes back with it, so the amount on the button is always the amount of the intent.
  const cardSelected = method?.kind === "STRIPE" && Boolean(view.stripePublishableKey);
  const paymentKey = view.paymentKey;
  const currentCard = card?.key === `${paymentKey}#${cardEpoch}` ? card : null;
  const needsCard = cardSelected && readyToPay && !currentCard;
  useEffect(() => {
    if (!needsCard) return;
    let cancelled = false;
    beginCardPaymentAction(storeId)
      .then((res) => {
        if (cancelled) return;
        if (res.view) setView(res.view);
        const key = `${res.view?.paymentKey ?? paymentKey}#${cardEpoch}`;
        if (res.ok && res.data) setCard({ key, clientSecret: res.data.clientSecret, error: null });
        else setCard({ key, clientSecret: null, error: res.ok ? "Card payments aren't available right now" : res.error });
      })
      .catch(() => {
        if (!cancelled) setCard({ key: `${paymentKey}#${cardEpoch}`, clientSecret: null, error: "We couldn't load the payment form. Check your connection and try again." });
      });
    return () => {
      cancelled = true;
    };
  }, [needsCard, paymentKey, cardEpoch, storeId]);

  const saveContact = () => {
    if (!typedEmail || !contactDirty) return;
    act(async () => void change(await setContactAction(storeId, { email: typedEmail, acceptsMarketing: marketing })));
  };

  const changeMarketing = (next: boolean) => {
    setMarketing(next);
    if (typedEmail) act(async () => void change(await setContactAction(storeId, { email: typedEmail, acceptsMarketing: next })));
  };

  const saveAddress = () => {
    if (pending) return;
    const invalid = addressErrors(address, view.settings);
    if (Object.keys(invalid).length) {
      setError(null);
      setFieldErrors(invalid);
      setFocusInvalid((n) => n + 1);
      return;
    }
    act(async () => {
      if (typedEmail && contactDirty && !submitted(await setContactAction(storeId, { email: typedEmail, acceptsMarketing: marketing }))) return;
      submitted(await setShippingAddressAction(storeId, address));
    });
  };

  const completeManual = () =>
    act(async () => {
      // the order is placed only at the price shown: the key comes from the latest view we rendered
      let paymentKey = view.paymentKey;
      if (contactDirty) {
        const saved = await setContactAction(storeId, { email: typedEmail, acceptsMarketing: marketing });
        if (!submitted(saved)) return;
        paymentKey = saved.view?.paymentKey ?? paymentKey;
      }
      const res = await completeManualAction(storeId, method!.id, paymentKey);
      if (!apply(res) || !res.ok) return;
      if (res.data?.orderToken) router.replace(`${base}/orders/${res.data.orderToken}`);
    });

  const processingUrl = (paymentIntentId: string) => `${base}/checkout/processing?payment_intent=${encodeURIComponent(paymentIntentId)}`;

  /** Place the order from a confirmed card payment; true when the page navigates away. */
  const finalizeCard = async (paymentIntentId: string) => {
    let res: Awaited<ReturnType<typeof finalizeCardPaymentAction>>;
    try {
      res = await finalizeCardPaymentAction(storeId, paymentIntentId);
    } catch {
      // the payment went through but we couldn't hear back: the processing page keeps checking
      router.replace(processingUrl(paymentIntentId));
      return true;
    }
    if (!apply(res) || !res.ok) {
      // pay again through whatever intent the server now has for this checkout
      setCardEpoch((n) => n + 1);
      return false;
    }
    router.replace(res.data?.orderToken ? `${base}/orders/${res.data.orderToken}` : processingUrl(paymentIntentId));
    return true;
  };

  /** The intent was cancelled because the checkout changed: re-render from the server's current view. */
  const orderChanged = () => {
    setCard(null);
    setError(ORDER_CHANGED);
    setNoticeAfterRefresh(ORDER_CHANGED);
    router.refresh();
  };

  const field = (name: keyof Address, label: string, opts: { required?: boolean; autoComplete?: string; className?: string; maxLength?: number } = {}) => (
    <label className={cn("block", opts.className)}>
      <span className="sr-only">{label}</span>
      <input
        className={inputClass}
        placeholder={`${label}${opts.required === false ? " (optional)" : ""}`}
        aria-label={label}
        aria-invalid={Boolean(fieldErrors[name])}
        autoComplete={opts.autoComplete}
        maxLength={opts.maxLength}
        value={(address[name] as string | null) ?? ""}
        onChange={(e) => setAddress((a) => ({ ...a, [name]: e.target.value }))}
      />
      {fieldErrors[name] && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors[name][0]}</span>}
    </label>
  );

  const provinceField = () => {
    const label = provinceLabel(address.countryCode);
    if (!provinces) {
      // free-text region: no code to match taxes or zones against
      return (
        <label className="block">
          <span className="sr-only">{label}</span>
          <input
            className={inputClass}
            placeholder={`${label} (optional)`}
            aria-label={label}
            aria-invalid={Boolean(fieldErrors.province)}
            autoComplete="address-level1"
            maxLength={100}
            value={address.province ?? address.provinceCode ?? ""}
            onChange={(e) => setAddress((a) => ({ ...a, province: e.target.value, provinceCode: null }))}
          />
          {fieldErrors.province && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors.province[0]}</span>}
        </label>
      );
    }
    // an older address saved with a value that isn't on the list still shows until it's changed
    const unlisted = address.provinceCode && !provinces.some((p) => p.code === address.provinceCode) ? address.provinceCode : null;
    return (
      <label className="block">
        <span className="sr-only">{label}</span>
        <select
          className={cn(inputClass, !address.provinceCode && "text-[color-mix(in_srgb,var(--sf-text)_55%,transparent)]")}
          aria-label={label}
          aria-required="true"
          required
          aria-invalid={Boolean(fieldErrors.provinceCode)}
          autoComplete="address-level1"
          value={address.provinceCode ?? ""}
          onChange={(e) => {
            const picked = provinces.find((p) => p.code === e.target.value) ?? null;
            setAddress((a) => ({ ...a, provinceCode: picked?.code ?? null, province: picked?.name ?? null }));
            setFieldErrors((errors) => without(errors, "provinceCode"));
          }}
        >
          <option value="" disabled>
            {label}
          </option>
          {unlisted && <option value={unlisted}>{address.province ?? unlisted}</option>}
          {provinces.map((p) => (
            <option key={p.code} value={p.code} className="text-[var(--sf-text)]">
              {p.name}
            </option>
          ))}
        </select>
        {fieldErrors.provinceCode && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors.provinceCode[0]}</span>}
      </label>
    );
  };

  const pickupOptions = view.deliveryOptions.filter((o) => o.type === "PICK_UP");

  const summary = (
    <div className="space-y-5">
      {/* the catalogue may print another currency; there is one number that can be paid and it is this one */}
      {view.market.displayCurrencyCode && view.market.displayCurrencyCode !== view.currencyCode && (
        <p className="rounded-[var(--sf-radius)] bg-[color-mix(in_srgb,var(--sf-text)_6%,transparent)] px-3 py-2 text-xs opacity-80">
          Prices at checkout are in {view.currencyCode}.
        </p>
      )}
      <ul className="space-y-4">
        {view.lines.map((l) => (
          <li key={l.id} className="flex items-center gap-4 text-sm">
            <span className="relative size-16 shrink-0 rounded-[calc(var(--sf-radius)*0.8)] border border-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {l.imageUrl && <img src={l.imageUrl} alt="" className="h-full w-full rounded-[calc(var(--sf-radius)*0.8)] object-cover" />}
              <span className="absolute -right-2 -top-2 grid size-5 place-items-center rounded-full bg-[color-mix(in_srgb,var(--sf-text)_65%,transparent)] text-[11px] text-white">
                <span className="sr-only">Quantity: </span>
                {l.quantity}
              </span>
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
          if (!code.trim() || pending) return;
          act(async () => {
            if (change(await applyDiscountCodeAction(storeId, code))) setCode("");
          });
        }}
      >
        <input
          className={inputClass}
          placeholder={view.giftCardsAccepted ? "Discount code or gift card" : "Discount code"}
          aria-label={view.giftCardsAccepted ? "Discount code or gift card" : "Discount code"}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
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
              <button type="button" aria-label={`Remove ${d.code}`} onClick={() => act(async () => void change(await removeDiscountCodeAction(storeId, d.code)))}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {view.giftCards.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Gift cards">
          {view.giftCards.map((g) => (
            <li key={g.id} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs", g.problem ? "bg-[color-mix(in_srgb,var(--sf-sale)_12%,transparent)] text-[var(--sf-sale)]" : "bg-[var(--sf-muted)]")}>
              <Gift className="size-3" />
              •••• {g.lastCharacters}
              {g.problem && <span className="opacity-80">· {g.problem}</span>}
              <button type="button" aria-label={`Remove gift card ending in ${g.lastCharacters}`} onClick={() => act(async () => void change(await removeGiftCardAction(storeId, g.id)))}>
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
            <dt>{pickupMode ? "Pickup" : "Shipping"}</dt>
            <dd>
              {view.totals.shipping == null ? (
                <span className="opacity-60">{pickupMode ? "Choose a pickup location" : "Enter shipping address"}</span>
              ) : view.totals.shipping === 0 ? (
                "Free"
              ) : (
                money(view.totals.shipping)
              )}
            </dd>
          </div>
        )}
        {!view.taxesIncluded && (
          <div className="flex justify-between"><dt>Estimated taxes</dt><dd>{money(view.totals.tax)}</dd></div>
        )}
        {view.giftCards
          .filter((g) => g.amount > 0)
          .map((g) => (
            <div key={g.id} className="flex justify-between">
              <dt className="inline-flex items-center gap-1.5">
                <Gift className="size-3.5" /> Gift card •••• {g.lastCharacters}
              </dt>
              <dd>-{money(g.amount)}</dd>
            </div>
          ))}
        <div className="flex items-baseline justify-between pt-2 text-lg font-semibold">
          <dt>Total</dt>
          <dd>
            <span className="mr-1.5 text-xs font-normal opacity-60">{view.currencyCode}</span>
            {money(view.totals.amountDue)}
          </dd>
        </div>
        {view.totals.giftCards > 0 && view.giftCards.some((g) => g.amount > 0 && g.balance > g.amount) && (
          <p className="text-right text-xs opacity-60">
            {view.giftCards
              .filter((g) => g.amount > 0 && g.balance > g.amount)
              .map((g) => `${money(g.balance - g.amount)} will remain on gift card •••• ${g.lastCharacters}`)
              .join(" · ")}
          </p>
        )}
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
        <span className="font-semibold">{money(view.totals.amountDue)}</span>
      </button>
      {summaryOpen && <div className="border-b border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-muted)] p-5 lg:hidden">{summary}</div>}

      <div ref={columnRef} className={cn("space-y-8 px-5 py-8 lg:pr-12", pending && "opacity-80")}>
        {view.problems.length > 0 && (
          <div role="alert" className="rounded-[var(--sf-radius)] border border-[var(--sf-sale)] p-4 text-sm text-[var(--sf-sale)]">
            {view.problems.map((p) => (
              <p key={p}>{p}</p>
            ))}
            <a href={`${base}/cart`} className="mt-2 inline-block underline underline-offset-4">Return to cart</a>
          </div>
        )}

        <section aria-labelledby="contact-h" className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="contact-h" className="text-xl font-semibold">Contact</h2>
            {!view.customer && view.accounts !== "DISABLED" && (
              <a href={`${base}/account/login?next=${encodeURIComponent(`${base}/checkout`)}`} className="text-sm underline underline-offset-4">
                Log in
              </a>
            )}
          </div>
          {view.customer ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)] px-4 py-3 text-sm">
                <span className="min-w-0">
                  <span className="block text-xs opacity-60">Account</span>
                  <span className="block truncate">{view.customer.email ?? view.email}</span>
                </span>
                <button
                  type="button"
                  disabled={pending}
                  className="shrink-0 underline underline-offset-4 disabled:opacity-50"
                  // On a REQUIRED store the logout is not reversible from here: it unlinks the cart
                  // (cancelling the open payment and releasing its holds) and this page then sends
                  // the buyer back to the login. Say that before it happens instead of after.
                  onClick={() => (view.accounts === "REQUIRED" ? setConfirmLogout(true) : logOut())}
                >
                  Log out
                </button>
              </div>
              {confirmLogout && view.accounts === "REQUIRED" && (
                <div role="alert" className="rounded-[var(--sf-radius)] border border-[var(--sf-sale)] px-4 py-3 text-sm">
                  <p>{view.storeName} needs an account to complete an order. Logging out clears this checkout — any card payment in progress and any gift cards held for it are released, and you&apos;ll be asked to log in again. Your cart is kept.</p>
                  <div className="mt-2 flex flex-wrap gap-4">
                    <button type="button" disabled={pending} className="underline underline-offset-4 disabled:opacity-50" onClick={logOut}>
                      Log out anyway
                    </button>
                    <button type="button" disabled={pending} className="underline underline-offset-4 disabled:opacity-50" onClick={() => setConfirmLogout(false)}>
                      Stay logged in
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <label className="block">
              <span className="sr-only">Email</span>
              <input className={inputClass} type="email" autoComplete="email" placeholder="Email" aria-label="Email" aria-invalid={Boolean(fieldErrors.email)} value={email} onChange={(e) => setEmail(e.target.value)} onBlur={saveContact} />
              {fieldErrors.email && <span className="mt-1 block text-xs text-[var(--sf-sale)]">{fieldErrors.email[0]}</span>}
            </label>
          )}
          {view.settings.showMarketingOption && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={marketing} onChange={(e) => changeMarketing(e.target.checked)} /> Email me with news and offers
            </label>
          )}
        </section>

        {view.requiresShipping && (
          <section aria-labelledby="delivery-h" className="space-y-3">
            <h2 id="delivery-h" className="text-xl font-semibold">Delivery</h2>
            {(view.pickupAvailable || pickupMode) && (
              <div role="radiogroup" aria-label="Delivery method" className="grid grid-cols-2 overflow-hidden rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)]">
                {(["SHIP", "PICKUP"] as const).map((mode) => {
                  const unavailable = mode === "PICKUP" && !view.pickupAvailable;
                  return (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={view.deliveryMode === mode}
                      disabled={unavailable}
                      title={unavailable ? "Pickup isn't available for the items in your cart" : undefined}
                      onClick={() => !pending && view.deliveryMode !== mode && act(async () => void change(await setDeliveryModeAction(storeId, mode)))}
                      className={cn("flex items-center justify-center gap-2 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-40", view.deliveryMode === mode && "bg-[var(--sf-muted)] font-medium")}
                    >
                      {mode === "SHIP" ? <Truck className="size-4" /> : <Package className="size-4" />} {mode === "SHIP" ? "Ship" : "Pick up"}
                    </button>
                  );
                })}
              </div>
            )}
            {view.deliveryMode === "SHIP" && (
              <form
                noValidate
                className="grid grid-cols-2 gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveAddress();
                }}
              >
                <label className="col-span-2 block">
                  <span className="sr-only">Country/Region</span>
                  <select
                    className={inputClass}
                    aria-label="Country/Region"
                    autoComplete="country"
                    value={address.countryCode}
                    onChange={(e) => {
                      const countryCode = e.target.value;
                      // a state or region belongs to its country, and so does the message about it
                      setAddress((a) => (a.countryCode === countryCode ? a : { ...a, countryCode, province: null, provinceCode: null }));
                      setFieldErrors((errors) => without(errors, "province", "provinceCode"));
                    }}
                  >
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
                {provinceField()}
                {field("zip", "Postal code", { autoComplete: "postal-code", maxLength: 20 })}
                {view.settings.phone !== "HIDDEN" && field("phone", "Phone", { required: view.settings.phone === "REQUIRED", autoComplete: "tel", maxLength: 30 })}
                <button type="submit" disabled={pending} className="sf-button col-span-2">
                  {addressSaved ? "Update address" : "Continue to shipping"}
                </button>
              </form>
            )}
          </section>
        )}

        {view.requiresShipping && (pickupMode || addressSaved) && (
          <section aria-labelledby="method-h" className="space-y-3">
            <h2 id="method-h" className="text-xl font-semibold">{pickupMode ? "Pickup location" : "Shipping method"}</h2>
            {pickupMode && pickupOptions.length === 0 ? (
              <p className="rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-4 text-sm">No pickup location has everything in your cart. Choose Ship to have your order delivered.</p>
            ) : view.unshippable ? (
              <p className="rounded-[var(--sf-radius)] bg-[var(--sf-muted)] p-4 text-sm">We don&apos;t ship to this address yet. Try a different address.</p>
            ) : (
              <div role="radiogroup" aria-label={pickupMode ? "Pickup location" : "Shipping method"} className="divide-y divide-[color-mix(in_srgb,var(--sf-text)_12%,transparent)] overflow-hidden rounded-[var(--sf-radius)] border border-[color-mix(in_srgb,var(--sf-text)_22%,transparent)]">
                {view.deliveryOptions.map((o) => (
                  <label key={o.handle} className={cn("flex cursor-pointer items-center gap-3 px-4 py-3 text-sm", view.selectedDeliveryHandle === o.handle && "bg-[var(--sf-muted)]")}>
                    <input type="radio" name="delivery" checked={view.selectedDeliveryHandle === o.handle} onChange={() => act(async () => void change(await selectDeliveryAction(storeId, o.handle)))} />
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
                  <label className={cn("flex cursor-pointer items-center gap-3 px-4 py-3 text-sm", method?.id === m.id && "bg-[var(--sf-muted)]")}>
                    <input type="radio" name="payment" checked={method?.id === m.id} onChange={() => setMethodId(m.id)} />
                    {m.name}
                  </label>
                  {method?.id === m.id && m.kind === "MANUAL" && m.details && <p className="whitespace-pre-line px-4 pb-4 text-sm opacity-75">{m.details}</p>}
                  {method?.id === m.id && m.kind === "STRIPE" && (
                    <div className="px-4 pb-4">
                      {!view.stripePublishableKey ? (
                        <p className="text-sm opacity-60">Card payments aren&apos;t available right now.</p>
                      ) : !readyToPay ? (
                        <p className="text-sm opacity-60">Complete your contact and delivery details to pay by card.</p>
                      ) : currentCard?.clientSecret ? (
                        <CardPaymentForm
                          publishableKey={view.stripePublishableKey}
                          clientSecret={currentCard.clientSecret}
                          base={base}
                          total={money(view.totals.amountDue)}
                          disabled={pending}
                          onError={setError}
                          onOrderChanged={orderChanged}
                          onFinalize={finalizeCard}
                        />
                      ) : currentCard?.error ? (
                        <div className="space-y-2 text-sm">
                          <p className="text-[var(--sf-sale)]">{currentCard.error}</p>
                          <button type="button" onClick={() => setCard(null)} className="underline underline-offset-4">
                            Try again
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm opacity-60" role="status">Loading secure payment form…</p>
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

      <aside aria-label="Order summary" className="hidden border-l border-[color-mix(in_srgb,var(--sf-text)_10%,transparent)] bg-[var(--sf-muted)] px-8 py-8 lg:block">
        <div className="sticky top-8">{summary}</div>
      </aside>
    </div>
  );
}
