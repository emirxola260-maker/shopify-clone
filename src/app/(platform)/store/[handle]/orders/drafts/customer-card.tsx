"use client";

import { useEffect, useId, useState } from "react";
import { Search, UserPlus, X } from "lucide-react";
import { Card } from "@/components/admin/page";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { DraftAddressForm, DraftCustomerSummary } from "@/server/modules/draft-orders/types";
import { searchDraftCustomersAction } from "./actions";
import { AddressDialog } from "./draft-dialogs";
import { addressLines } from "./format";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Customer card of the draft editor: pick an existing store customer (search by name, email or
 * phone), or type an email for a new customer (created when the order is completed), and edit the
 * shipping address the order ships to and is taxed at.
 */
export function DraftCustomerCard(props: {
  handle: string;
  readOnly: boolean;
  customer: DraftCustomerSummary | null;
  email: string;
  emailError?: string | null;
  shippingAddress: DraftAddressForm | null;
  defaultCountry: string;
  onSelectCustomer: (c: DraftCustomerSummary) => void;
  onSetEmail: (email: string) => void;
  onClear: () => void;
  onAddress: (a: DraftAddressForm | null) => void;
}) {
  const { handle, readOnly, customer, email, shippingAddress } = props;
  const [editingAddress, setEditingAddress] = useState(false);
  const hasContact = Boolean(customer || email);

  return (
    <Card
      title="Customer"
      actions={
        hasContact && !readOnly ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove customer" onClick={props.onClear}>
            <X className="size-4" aria-hidden />
          </Button>
        ) : undefined
      }
    >
      {customer ? (
        <div className="space-y-0.5 text-[13px]">
          <p className="font-medium text-[var(--p-link)]">{customer.name ?? customer.email ?? "Customer"}</p>
          {customer.email && <p className="text-[var(--p-text-subdued)]">{customer.email}</p>}
          {customer.phone && <p className="text-[var(--p-text-subdued)]">{customer.phone}</p>}
          <p className="text-[var(--p-text-subdued)]">
            {customer.numberOfOrders === 0 ? "No orders" : customer.numberOfOrders === 1 ? "1 order" : `${customer.numberOfOrders} orders`}
          </p>
          {customer.taxExempt && <p className="pt-1 text-xs text-[var(--p-text-subdued)]">This customer is tax exempt</p>}
        </div>
      ) : email ? (
        <div className="space-y-0.5 text-[13px]">
          <p className="font-medium">{email}</p>
          <p className="text-[var(--p-text-subdued)]">New customer, created when the order is completed</p>
          {props.emailError && <p className="text-xs text-[var(--p-critical)]">{props.emailError}</p>}
        </div>
      ) : readOnly ? (
        <p className="text-[13px] text-[var(--p-text-subdued)]">No customer</p>
      ) : (
        <CustomerSearch handle={handle} onSelect={props.onSelectCustomer} onEmail={props.onSetEmail} />
      )}

      {(hasContact || shippingAddress) && (
        <div className="mt-4 border-t border-[var(--p-border)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold">Shipping address</h3>
            {!readOnly && (
              <Button type="button" variant="link" size="xs" className="h-auto px-0 text-[var(--p-link)]" onClick={() => setEditingAddress(true)}>
                {shippingAddress ? "Edit shipping address" : "Add shipping address"}
              </Button>
            )}
          </div>
          {shippingAddress ? (
            <address className="mt-1 text-[13px] not-italic text-[var(--p-text-subdued)]" aria-label="Shipping address">
              {addressLines(shippingAddress).map((l) => (
                <span key={l} className="block">
                  {l}
                </span>
              ))}
            </address>
          ) : (
            <p className="mt-1 text-[13px] text-[var(--p-text-subdued)]">No shipping address provided</p>
          )}
        </div>
      )}

      {editingAddress && (
        <AddressDialog
          initial={shippingAddress}
          defaultCountry={props.defaultCountry}
          onClose={() => setEditingAddress(false)}
          onSave={(a) => {
            props.onAddress(a);
            setEditingAddress(false);
          }}
        />
      )}
    </Card>
  );
}

function CustomerSearch({ handle, onSelect, onEmail }: { handle: string; onSelect: (c: DraftCustomerSummary) => void; onEmail: (email: string) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<DraftCustomerSummary[] | null>(null);
  const listId = useId();
  const term = q.trim();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = setTimeout(() => {
      searchDraftCustomersAction(handle, term)
        .then((rows) => !cancelled && setResults(rows))
        .catch(() => !cancelled && setResults([]));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [handle, term, open]);

  const isEmail = EMAIL.test(term);
  const exact = results?.some((c) => c.email?.toLowerCase() === term.toLowerCase());

  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[var(--p-text-subdued)]" aria-hidden />
      <Input
        aria-expanded={open}
        aria-controls={listId}
        aria-label="Search or create a customer"
        placeholder="Search or create a customer"
        className="pl-8"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "Enter" && isEmail && !exact) {
            e.preventDefault();
            onEmail(term.toLowerCase());
          }
        }}
      />
      {open && (
        // mousedown would blur the input (closing the list) before a click lands on some browsers
        <ul id={listId} aria-label="Customer search results" onMouseDown={(e) => e.preventDefault()} className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-lg border border-[var(--p-border)] bg-[var(--p-surface)] p-1 shadow-lg">
          {isEmail && !exact && (
            <li>
              <button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] hover:bg-[var(--p-surface-hover)]" onClick={() => onEmail(term.toLowerCase())}>
                <UserPlus className="size-4 text-[var(--p-text-subdued)]" aria-hidden />
                <span>
                  Create a new customer <span className="font-medium">{term.toLowerCase()}</span>
                </span>
              </button>
            </li>
          )}
          {results === null && <li className="px-2 py-3 text-center text-[13px] text-[var(--p-text-subdued)]">Loading…</li>}
          {results?.map((c) => (
            <li key={c.id}>
              <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-[var(--p-surface-hover)]" onClick={() => onSelect(c)}>
                <span className="block font-medium">{c.name ?? c.email ?? "Unnamed customer"}</span>
                {c.name && c.email && <span className="block text-xs text-[var(--p-text-subdued)]">{c.email}</span>}
              </button>
            </li>
          ))}
          {results?.length === 0 && !isEmail && (
            <li className="px-2 py-3 text-center text-[13px] text-[var(--p-text-subdued)]">{term ? "No customers found. Enter an email to create one." : "No customers yet. Enter an email to create one."}</li>
          )}
        </ul>
      )}
    </div>
  );
}
