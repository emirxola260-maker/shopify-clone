"use client";

import { Field } from "@/components/admin/fields";
import { Input } from "@/components/ui/input";
import { COUNTRIES } from "@/lib/countries";
import { provinceLabel, provincesFor } from "@/lib/provinces";
import type { AddressFormValue } from "@/lib/customers/schemas";

export const selectClass = "h-9 w-full rounded-md border border-[var(--p-border-strong)] bg-white px-2 text-sm aria-[invalid=true]:border-[var(--p-critical)]";

const SORTED_COUNTRIES = [...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name));

/**
 * Postal address inputs (Shopify's address form order). The region is a subdivision select for
 * countries that have a list and free text elsewhere; both are sent as `provinceCode` and the
 * server sorts them out. `errors` are keyed by field name.
 */
export function AddressFields({
  value,
  onChange,
  errors = {},
  idPrefix,
}: {
  value: AddressFormValue;
  onChange: (next: AddressFormValue) => void;
  errors?: Partial<Record<keyof AddressFormValue, string>>;
  idPrefix: string;
}) {
  const set = (key: keyof AddressFormValue, v: string) => onChange({ ...value, [key]: v });
  const provinces = provincesFor(value.countryCode);
  const regionLabel = provinceLabel(value.countryCode);
  const id = (k: keyof AddressFormValue) => `${idPrefix}-${k}`;
  const text = (k: keyof AddressFormValue, label: string, opts: { className?: string; autoComplete?: string; type?: string } = {}) => (
    <Field label={label} htmlFor={id(k)} error={errors[k]} className={opts.className}>
      <Input id={id(k)} type={opts.type} autoComplete={opts.autoComplete} value={value[k]} aria-invalid={errors[k] ? true : undefined} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Country/region" htmlFor={id("countryCode")} error={errors.countryCode} className="sm:col-span-2">
        <select
          id={id("countryCode")}
          className={selectClass}
          value={value.countryCode}
          aria-invalid={errors.countryCode ? true : undefined}
          onChange={(e) => onChange({ ...value, countryCode: e.target.value, provinceCode: "" })}
        >
          <option value="">Select a country</option>
          {SORTED_COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      {text("firstName", "First name", { autoComplete: "off" })}
      {text("lastName", "Last name", { autoComplete: "off" })}
      {text("company", "Company", { className: "sm:col-span-2", autoComplete: "off" })}
      {text("address1", "Address", { className: "sm:col-span-2", autoComplete: "off" })}
      {text("address2", "Apartment, suite, etc.", { className: "sm:col-span-2", autoComplete: "off" })}
      {text("city", "City", { autoComplete: "off" })}
      <Field label={regionLabel} htmlFor={id("provinceCode")} error={errors.provinceCode}>
        {provinces ? (
          <select id={id("provinceCode")} className={selectClass} value={value.provinceCode} aria-invalid={errors.provinceCode ? true : undefined} onChange={(e) => set("provinceCode", e.target.value)}>
            <option value="">Select a {regionLabel.toLowerCase()}</option>
            {provinces.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <Input id={id("provinceCode")} value={value.provinceCode} autoComplete="off" onChange={(e) => set("provinceCode", e.target.value)} />
        )}
      </Field>
      {text("zip", value.countryCode === "US" ? "ZIP code" : "Postal code", { autoComplete: "off" })}
      {text("phone", "Phone", { type: "tel", autoComplete: "off" })}
    </div>
  );
}

/** Field errors of an address sent as `address.city` etc. → keyed by field. */
export function addressErrors(fieldErrors: Record<string, string[]> | undefined, prefix = ""): Partial<Record<keyof AddressFormValue, string>> {
  const out: Partial<Record<keyof AddressFormValue, string>> = {};
  for (const [key, messages] of Object.entries(fieldErrors ?? {})) {
    if (!key.startsWith(prefix)) continue;
    const field = key.slice(prefix.length);
    if (field) out[field as keyof AddressFormValue] = messages[0];
  }
  return out;
}
