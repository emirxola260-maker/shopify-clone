"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, MoneyInput } from "@/components/admin/fields";
import type { DraftAppliedDiscount, DraftShipping } from "@/server/modules/draft-orders/pricing";
import type { DraftAddressForm } from "@/server/modules/draft-orders/types";
import { emptyDraftAddress } from "@/server/modules/draft-orders/types";
import { countryName } from "../_lib/format";
import { COUNTRY_CODES } from "./countries";

const selectClass = "h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm";

// ───────────── custom item ─────────────

export type CustomItemValue = { title: string; price: number; quantity: number; taxable: boolean; requiresShipping: boolean };

export function CustomItemDialog({ currency, initial, onClose, onSave }: { currency: string; initial: CustomItemValue | null; onClose: () => void; onSave: (v: CustomItemValue) => void }) {
  const [v, setV] = useState<CustomItemValue>(initial ?? { title: "", price: 0, quantity: 1, taxable: true, requiresShipping: true });
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!v.title.trim()) return setError("Enter an item name");
    if (!Number.isInteger(v.quantity) || v.quantity < 1) return setError("Quantity must be at least 1");
    onSave({ ...v, title: v.title.trim() });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit custom item" : "Add custom item"}</DialogTitle>
          <DialogDescription className="sr-only">An item that is not in your product catalog.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
            <Field label="Item name" htmlFor="custom-item-title" error={error}>
              <Input id="custom-item-title" autoFocus value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
            </Field>
            <Field label="Price" htmlFor="custom-item-price">
              <MoneyInput id="custom-item-price" currency={currency} value={v.price} onChange={(p) => setV({ ...v, price: p ?? 0 })} />
            </Field>
            <Field label="Quantity" htmlFor="custom-item-quantity">
              <Input id="custom-item-quantity" type="number" min={1} value={v.quantity} onChange={(e) => setV({ ...v, quantity: Math.floor(Number(e.target.value)) || 0 })} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={v.taxable} onCheckedChange={(c) => setV({ ...v, taxable: c === true })} />
            Item is taxable
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={v.requiresShipping} onCheckedChange={(c) => setV({ ...v, requiresShipping: c === true })} />
            Item is a physical product
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{initial ? "Done" : "Add item"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── discount ─────────────

export function DiscountDialog({ currency, initial, onClose, onApply }: { currency: string; initial: DraftAppliedDiscount | null; onClose: () => void; onApply: (d: DraftAppliedDiscount | null) => void }) {
  const [valueType, setValueType] = useState<DraftAppliedDiscount["valueType"]>(initial?.valueType ?? "FIXED_AMOUNT");
  const [amount, setAmount] = useState<number | null>(initial?.valueType === "FIXED_AMOUNT" ? initial.value : null);
  const [percent, setPercent] = useState(initial?.valueType === "PERCENTAGE" ? String(initial.value / 100) : "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (valueType === "PERCENTAGE") {
      const n = Number(percent.replace(",", "."));
      if (!percent.trim() || !Number.isFinite(n) || n <= 0) return setError("Enter a percentage greater than 0");
      if (n > 100) return setError("A percentage discount can't be more than 100%");
      if (Math.round(n * 100) !== n * 100 && Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return setError("Use at most 2 decimals");
      return onApply({ valueType, value: Math.round(n * 100), title: title.trim() || null });
    }
    if (!amount || amount <= 0) return setError("Enter an amount greater than 0");
    onApply({ valueType, value: amount, title: title.trim() || null });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit discount" : "Add discount"}</DialogTitle>
          <DialogDescription className="sr-only">A discount on the whole order, shared across its items.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Discount type" htmlFor="discount-type">
              <select
                id="discount-type"
                className={selectClass}
                value={valueType}
                onChange={(e) => {
                  setValueType(e.target.value as DraftAppliedDiscount["valueType"]);
                  setError(null);
                }}
              >
                <option value="FIXED_AMOUNT">Amount</option>
                <option value="PERCENTAGE">Percentage</option>
              </select>
            </Field>
            <Field label="Value" htmlFor="discount-value" error={error}>
              {valueType === "PERCENTAGE" ? (
                <div className="relative">
                  <Input id="discount-value" inputMode="decimal" autoFocus value={percent} onChange={(e) => setPercent(e.target.value)} className="pr-7" />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-[var(--p-text-subdued)]">%</span>
                </div>
              ) : (
                <MoneyInput id="discount-value" currency={currency} value={amount} allowEmpty onChange={setAmount} />
              )}
            </Field>
          </div>
          <Field label="Reason for discount" htmlFor="discount-title" help="Your customer can see this reason">
            <Input id="discount-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <DialogFooter className="sm:justify-between">
            {initial ? (
              <Button type="button" variant="ghost" className="text-[var(--p-critical)]" onClick={() => onApply(null)}>
                Remove discount
              </Button>
            ) : (
              <span />
            )}
            <span className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Apply</Button>
            </span>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── shipping ─────────────

export function ShippingDialog({ currency, initial, onClose, onApply }: { currency: string; initial: DraftShipping | null; onClose: () => void; onApply: (s: DraftShipping | null) => void }) {
  const [mode, setMode] = useState<"free" | "custom">(initial && initial.price === 0 && initial.title === "Free shipping" ? "free" : "custom");
  const [title, setTitle] = useState(initial && !(initial.price === 0 && initial.title === "Free shipping") ? initial.title : "");
  const [price, setPrice] = useState<number | null>(initial && initial.title !== "Free shipping" ? initial.price : null);
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (mode === "free") return onApply({ title: "Free shipping", price: 0 });
    if (!title.trim()) return setError("Enter a rate name");
    onApply({ title: title.trim(), price: price ?? 0 });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add shipping</DialogTitle>
          <DialogDescription className="sr-only">Choose free shipping or a custom rate for this order.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="flex items-center gap-2 text-[13px]">
            <input type="radio" name="draft-shipping-mode" checked={mode === "free"} onChange={() => setMode("free")} className="size-4 accent-[var(--p-text)]" />
            Free shipping
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="radio" name="draft-shipping-mode" checked={mode === "custom"} onChange={() => setMode("custom")} className="size-4 accent-[var(--p-text)]" />
            Custom
          </label>
          {mode === "custom" && (
            <div className="grid gap-4 pl-6 sm:grid-cols-[2fr_1fr]">
              <Field label="Rate name" htmlFor="shipping-title" error={error}>
                <Input id="shipping-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
              </Field>
              <Field label="Price" htmlFor="shipping-price">
                <MoneyInput id="shipping-price" currency={currency} value={price} allowEmpty onChange={setPrice} />
              </Field>
            </div>
          )}
          <DialogFooter className="pt-2 sm:justify-between">
            {initial ? (
              <Button type="button" variant="ghost" className="text-[var(--p-critical)]" onClick={() => onApply(null)}>
                Remove shipping
              </Button>
            ) : (
              <span />
            )}
            <span className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Done</Button>
            </span>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── invoice ─────────────

export type InvoiceValue = { to: string; subject: string; message: string };

export function InvoiceDialog({ draftName, defaultTo, sending, onClose, onSend }: { draftName: string | null; defaultTo: string; sending: boolean; onClose: () => void; onSend: (v: InvoiceValue) => void }) {
  const [v, setV] = useState<InvoiceValue>({ to: defaultTo, subject: "", message: "" });
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send invoice</DialogTitle>
          <DialogDescription>The customer gets a link to review the order and complete it.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.to.trim())) return setError("Enter a valid email");
            onSend({ ...v, to: v.to.trim() });
          }}
        >
          <Field label="To" htmlFor="invoice-to" error={error}>
            <Input id="invoice-to" type="email" autoFocus value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} />
          </Field>
          <Field label="Subject" htmlFor="invoice-subject">
            <Input id="invoice-subject" placeholder={draftName ? `Invoice ${draftName}` : "Invoice"} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />
          </Field>
          <Field label="Custom message (optional)" htmlFor="invoice-message">
            <Textarea id="invoice-message" rows={4} value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={sending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={sending}>
              {sending ? "Sending…" : "Send invoice"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── address ─────────────

export function AddressDialog({ initial, defaultCountry, onClose, onSave }: { initial: DraftAddressForm | null; defaultCountry: string; onClose: () => void; onSave: (a: DraftAddressForm | null) => void }) {
  const [a, setA] = useState<DraftAddressForm>(initial ?? { ...emptyDraftAddress(), countryCode: defaultCountry });
  const [errors, setErrors] = useState<Partial<Record<keyof DraftAddressForm, string>>>({});
  const countries = useMemo(() => COUNTRY_CODES.map((code) => ({ code, name: countryName(code) })).sort((x, y) => x.name.localeCompare(y.name)), []);
  const set = (k: keyof DraftAddressForm, value: string) => setA((cur) => ({ ...cur, [k]: value }));
  const submit = () => {
    const next: typeof errors = {};
    if (!a.countryCode) next.countryCode = "Choose a country";
    if (!a.lastName.trim()) next.lastName = "Enter a last name";
    if (!a.address1.trim()) next.address1 = "Enter an address";
    if (!a.city.trim()) next.city = "Enter a city";
    setErrors(next);
    if (Object.keys(next).length) return;
    onSave({ ...a, provinceCode: a.provinceCode.trim().toUpperCase() });
  };
  const text = (k: keyof DraftAddressForm, label: string, className?: string) => (
    <Field label={label} htmlFor={`address-${k}`} error={errors[k]} className={className}>
      <Input id={`address-${k}`} value={a[k]} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit shipping address" : "Add shipping address"}</DialogTitle>
          <DialogDescription className="sr-only">Where this order ships. Also used to estimate taxes.</DialogDescription>
        </DialogHeader>
        <form
          className="grid max-h-[65vh] gap-3 overflow-y-auto px-0.5 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="Country/region" htmlFor="address-countryCode" error={errors.countryCode} className="sm:col-span-2">
            <select id="address-countryCode" className={selectClass} value={a.countryCode} onChange={(e) => set("countryCode", e.target.value)}>
              <option value="">Select a country</option>
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          {text("firstName", "First name")}
          {text("lastName", "Last name")}
          {text("company", "Company", "sm:col-span-2")}
          {text("address1", "Address", "sm:col-span-2")}
          {text("address2", "Apartment, suite, etc.", "sm:col-span-2")}
          {text("city", "City")}
          {text("provinceCode", "State/province code")}
          {text("zip", "ZIP/postal code")}
          {text("phone", "Phone")}
          <DialogFooter className="pt-2 sm:col-span-2 sm:justify-between">
            {initial ? (
              <Button type="button" variant="ghost" className="text-[var(--p-critical)]" onClick={() => onSave(null)}>
                Remove address
              </Button>
            ) : (
              <span />
            )}
            <span className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Done</Button>
            </span>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
