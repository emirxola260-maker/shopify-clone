"use client";

import { useState, useTransition } from "react";
import { ExternalLink, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { AdminPage, Card } from "@/components/admin/page";
import { SaveBar } from "@/components/admin/save-bar";
import { CUSTOMER_ACCOUNTS_OPTIONS } from "@/lib/schemas/checkout-settings";
import { cn } from "@/lib/utils";
import { saveCustomerAccountsAction } from "./actions";

type Setting = (typeof CUSTOMER_ACCOUNTS_OPTIONS)[number]["value"];

export function CustomerAccountsForm({
  handle,
  initial,
  canEdit,
  accountUrl,
  stats,
}: {
  handle: string;
  initial: Setting;
  canEdit: boolean;
  accountUrl: string;
  stats: { withAccount: number; total: number };
}) {
  const [value, setValue] = useState<Setting>(initial);
  const [baseline, setBaseline] = useState<Setting>(initial);
  const [saving, start] = useTransition();

  const save = () =>
    start(async () => {
      const res = await saveCustomerAccountsAction(handle, { customerAccounts: value });
      if (!res.ok) return void toast.error(res.error);
      setBaseline(value);
      toast.success("Customer accounts saved");
    });

  return (
    <>
      <SaveBar dirty={value !== baseline} saving={saving} onSave={save} onDiscard={() => setValue(baseline)} />
      <AdminPage title="Customer accounts" subtitle="Let customers log in to see their orders, save addresses and check out faster.">
        <div className="space-y-4">
          <Card title="Accounts">
            <fieldset disabled={!canEdit || saving} className="space-y-3">
              <legend className="sr-only">Customer accounts</legend>
              {CUSTOMER_ACCOUNTS_OPTIONS.map((o) => (
                <label key={o.value} className={cn("flex cursor-pointer gap-3 rounded-lg border border-[var(--p-border)] p-3", value === o.value && "border-[var(--p-border-strong)] bg-[var(--p-surface-secondary)]")}>
                  <input type="radio" name="customerAccounts" className="mt-1" checked={value === o.value} onChange={() => setValue(o.value)} />
                  <span>
                    <span className="block text-sm font-medium">{o.label}</span>
                    <span className="block text-sm text-[var(--p-text-subdued)]">{o.help}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!canEdit && <p className="mt-3 text-sm text-[var(--p-text-subdued)]">You can view this setting but not change it.</p>}
          </Card>

          <Card title="How customers log in">
            <p className="flex items-start gap-2 text-sm">
              <KeyRound className="mt-0.5 size-4 shrink-0 text-[var(--p-text-subdued)]" />
              <span>Customers enter their email and receive a 6-digit code that expires after 5 minutes. No password is needed. The first login creates the account and links it to earlier orders placed with the same email.</span>
            </p>
            <p className="mt-3 text-sm text-[var(--p-text-subdued)]">
              {stats.withAccount} of {stats.total} customer{stats.total === 1 ? "" : "s"} have logged in to an account.
            </p>
            {baseline !== "DISABLED" && (
              <a href={accountUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm text-[var(--p-link)] hover:underline">
                Open the account page <ExternalLink className="size-3.5" />
              </a>
            )}
          </Card>
        </div>
      </AdminPage>
    </>
  );
}
