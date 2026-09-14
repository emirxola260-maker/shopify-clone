"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/lib/action";
import { COUNTRIES } from "@/lib/countries";
import { findProvince, provinceLabel, provincesFor } from "@/lib/provinces";
import type { CustomerAddressView } from "@/server/modules/customer-accounts/addresses";
import { createAddressAction, deleteAddressAction, setDefaultAddressAction, updateAddressAction } from "./actions";
import { cardClass, errorTextClass, inputClass, labelTextClass, linkButtonClass, pillClass } from "./styles";

const CONNECTION_ERROR = "We couldn't reach the store. Check your connection and try again.";

type FormValue = {
  firstName: string;
  lastName: string;
  company: string;
  address1: string;
  address2: string;
  city: string;
  countryCode: string;
  provinceCode: string;
  province: string;
  zip: string;
  phone: string;
};

function toForm(a: CustomerAddressView | null, defaultCountry: string): FormValue {
  const countryCode = a?.countryCode ?? defaultCountry;
  // a saved state/province ("IL", "Illinois") is matched to the country's list
  const match = a ? (findProvince(countryCode, a.provinceCode) ?? findProvince(countryCode, a.province)) : null;
  return {
    firstName: a?.firstName ?? "",
    lastName: a?.lastName ?? "",
    company: a?.company ?? "",
    address1: a?.address1 ?? "",
    address2: a?.address2 ?? "",
    city: a?.city ?? "",
    countryCode,
    provinceCode: match?.code ?? "",
    province: match?.name ?? a?.province ?? "",
    zip: a?.zip ?? "",
    phone: a?.phone ?? "",
  };
}

/** What the server would reject (same messages), so every missing field is flagged at once. */
function formErrors(v: FormValue) {
  const errors: Record<string, string[]> = {};
  if (!v.lastName.trim()) errors.lastName = ["Enter a last name"];
  if (!v.address1.trim()) errors.address1 = ["Enter an address"];
  if (!v.city.trim()) errors.city = ["Enter a city"];
  const provinces = provincesFor(v.countryCode);
  if (provinces && !provinces.some((p) => p.code === v.provinceCode)) errors.provinceCode = [`Select a ${provinceLabel(v.countryCode).toLowerCase()}`];
  return errors;
}

const toPayload = (v: FormValue) => {
  const listed = provincesFor(v.countryCode);
  return { ...v, provinceCode: listed ? v.provinceCode : "", province: listed ? (listed.find((p) => p.code === v.provinceCode)?.name ?? "") : v.province };
};

type Submit = (value: ReturnType<typeof toPayload>, makeDefault: boolean) => Promise<ActionResult<unknown>>;

/** The customer's saved addresses: add, edit, delete and choose the default. */
export function AddressBook({ addresses, defaultCountry }: { addresses: CustomerAddressView[]; defaultCountry: string }) {
  const [editing, setEditing] = useState<string | null>(null); // an address id, or "new"
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // an open form or delete prompt is transient: close it when navigation hides this page
  useLayoutEffect(
    () => () => {
      setEditing(null);
      setConfirming(null);
      setError(null);
    },
    [],
  );

  const open = (id: string | null) => {
    setEditing(id);
    setConfirming(null);
    setError(null);
  };

  const save: Submit = async (value, makeDefault) => {
    const res = editing === "new" ? await createAddressAction(value, makeDefault) : await updateAddressAction(editing, value, makeDefault);
    if (res.ok) setEditing(null);
    return res;
  };

  const act = (work: () => Promise<ActionResult<unknown>>) =>
    start(async () => {
      setError(null);
      try {
        const res = await work();
        if (!res.ok) setError(res.error);
        else setConfirming(null);
      } catch {
        setError(CONNECTION_ERROR);
      }
    });

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="text-sm text-[var(--sf-sale)]">
          {error}
        </p>
      )}

      {editing === "new" ? (
        <div className={cn(cardClass, "p-5 sm:p-6")}>
          <h2 className="mb-5 text-lg font-medium">Add a new address</h2>
          <AddressForm initial={toForm(null, defaultCountry)} isDefault={false} defaultChecked={addresses.length === 0} onCancel={() => open(null)} onSubmit={save} />
        </div>
      ) : (
        <button type="button" className="sf-button-secondary" onClick={() => open("new")}>
          Add address
        </button>
      )}

      {addresses.length === 0 && editing !== "new" && <p className="opacity-70">You haven&apos;t saved any addresses yet.</p>}

      {addresses.length > 0 && (
        <ul className={cn("grid gap-4 sm:grid-cols-2", pending && "opacity-70")} aria-label="Saved addresses">
          {addresses.map((a) => {
            const summary = a.address1 ?? a.lines[0] ?? "";
            return (
              <li key={a.id} className={cn(cardClass, "p-5", editing === a.id && "sm:col-span-2 sm:p-6")}>
                {editing === a.id ? (
                  <>
                    <h2 className="mb-5 text-lg font-medium">Edit address</h2>
                    <AddressForm initial={toForm(a, defaultCountry)} isDefault={a.isDefault} defaultChecked={false} onCancel={() => open(null)} onSubmit={save} />
                  </>
                ) : (
                  <>
                    {a.isDefault && <span className={cn(pillClass, "mb-3 font-medium")}>Default address</span>}
                    <address className="text-sm not-italic leading-6">
                      {a.lines.map((line, i) => (
                        <span key={i} className="block">
                          {line}
                        </span>
                      ))}
                    </address>
                    {confirming === a.id ? (
                      <div className="mt-4 space-y-3 text-sm">
                        <p className="font-medium">Delete this address?</p>
                        <div className="flex flex-wrap gap-4">
                          <button type="button" className={cn(linkButtonClass, "text-[var(--sf-sale)]")} disabled={pending} onClick={() => act(() => deleteAddressAction(a.id))}>
                            Delete
                          </button>
                          <button type="button" className={linkButtonClass} disabled={pending} onClick={() => setConfirming(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
                        <button type="button" className={linkButtonClass} disabled={pending} onClick={() => open(a.id)}>
                          Edit<span className="sr-only"> address {summary}</span>
                        </button>
                        <button
                          type="button"
                          className={linkButtonClass}
                          disabled={pending}
                          onClick={() => {
                            setEditing(null);
                            setError(null);
                            setConfirming(a.id);
                          }}
                        >
                          Delete<span className="sr-only"> address {summary}</span>
                        </button>
                        {!a.isDefault && (
                          <button type="button" className={linkButtonClass} disabled={pending} onClick={() => act(() => setDefaultAddressAction(a.id))}>
                            Set as default<span className="sr-only"> address: {summary}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AddressForm({
  initial,
  isDefault,
  defaultChecked,
  onCancel,
  onSubmit,
}: {
  initial: FormValue;
  isDefault: boolean;
  defaultChecked: boolean;
  onCancel: () => void;
  onSubmit: Submit;
}) {
  const [value, setValue] = useState(initial);
  const [makeDefault, setMakeDefault] = useState(defaultChecked);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);
  const uid = useId();

  // keyboard and screen-reader users land on the first field that needs fixing
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [focusInvalid]);

  const provinces = provincesFor(value.countryCode);
  const regionLabel = provinceLabel(value.countryCode);
  const clearError = (...keys: string[]) => setFieldErrors((errors) => Object.fromEntries(Object.entries(errors).filter(([k]) => !keys.includes(k))));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const invalid = formErrors(value);
    if (Object.keys(invalid).length) {
      setError(null);
      setFieldErrors(invalid);
      setFocusInvalid((n) => n + 1);
      return;
    }
    start(async () => {
      try {
        const res = await onSubmit(toPayload(value), makeDefault);
        if (!res.ok) {
          setError(res.error);
          setFieldErrors(res.fieldErrors ?? {});
          if (res.fieldErrors) setFocusInvalid((n) => n + 1);
        }
      } catch {
        setError(CONNECTION_ERROR);
      }
    });
  };

  // the label names the control; its error describes it (never part of the name)
  const control = (name: string) => ({
    id: `${uid}-${name}`,
    name,
    "aria-invalid": Boolean(fieldErrors[name]),
    "aria-describedby": fieldErrors[name] ? `${uid}-${name}-error` : undefined,
  });
  const errorLine = (name: string) =>
    fieldErrors[name] && (
      <span id={`${uid}-${name}-error`} className={errorTextClass}>
        {fieldErrors[name][0]}
      </span>
    );
  const labelFor = (name: string, label: string, optional = false) => (
    <label htmlFor={`${uid}-${name}`} className={labelTextClass}>
      {label}
      {optional && <span className="opacity-60"> (optional)</span>}
    </label>
  );

  const field = (name: keyof FormValue, label: string, opts: { autoComplete?: string; optional?: boolean; className?: string; maxLength?: number; type?: string } = {}) => (
    <div className={opts.className}>
      {labelFor(name, label, opts.optional)}
      <input
        {...control(name)}
        type={opts.type ?? "text"}
        className={inputClass}
        autoComplete={opts.autoComplete}
        maxLength={opts.maxLength ?? 100}
        value={value[name]}
        onChange={(e) => {
          const next = e.target.value;
          setValue((v) => ({ ...v, [name]: next }));
          clearError(name);
        }}
      />
      {errorLine(name)}
    </div>
  );

  return (
    <form ref={formRef} noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        {labelFor("countryCode", "Country/Region")}
        <select
          {...control("countryCode")}
          className={inputClass}
          autoComplete="country"
          value={value.countryCode}
          onChange={(e) => {
            const countryCode = e.target.value;
            // a state or region belongs to its country
            setValue((v) => (v.countryCode === countryCode ? v : { ...v, countryCode, provinceCode: "", province: "" }));
            clearError("countryCode", "provinceCode", "province");
          }}
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
        {errorLine("countryCode")}
      </div>
      {field("firstName", "First name", { autoComplete: "given-name", optional: true })}
      {field("lastName", "Last name", { autoComplete: "family-name" })}
      {field("company", "Company", { autoComplete: "organization", optional: true, className: "sm:col-span-2" })}
      {field("address1", "Address", { autoComplete: "address-line1", className: "sm:col-span-2", maxLength: 255 })}
      {field("address2", "Apartment, suite, etc.", { autoComplete: "address-line2", optional: true, className: "sm:col-span-2", maxLength: 255 })}
      {field("city", "City", { autoComplete: "address-level2" })}
      {provinces ? (
        <div>
          {labelFor("provinceCode", regionLabel)}
          <select
            {...control("provinceCode")}
            className={inputClass}
            autoComplete="address-level1"
            value={value.provinceCode}
            onChange={(e) => {
              const provinceCode = e.target.value;
              setValue((v) => ({ ...v, provinceCode }));
              clearError("provinceCode");
            }}
          >
            <option value="" disabled>
              Select…
            </option>
            {provinces.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
          {errorLine("provinceCode")}
        </div>
      ) : (
        field("province", regionLabel, { autoComplete: "address-level1", optional: true })
      )}
      {field("zip", "Postal code", { autoComplete: "postal-code", optional: true, maxLength: 20 })}
      {field("phone", "Phone", { autoComplete: "tel", optional: true, type: "tel", maxLength: 30 })}

      <div className="sm:col-span-2">
        {isDefault ? (
          <p className="text-sm opacity-70">This is your default address.</p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
            Set as default address
          </label>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-[var(--sf-sale)] sm:col-span-2">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-5 sm:col-span-2">
        <button type="submit" className="sf-button disabled:opacity-60" disabled={pending}>
          {pending ? "Saving…" : "Save address"}
        </button>
        <button type="button" className={linkButtonClass} onClick={onCancel} disabled={pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}
